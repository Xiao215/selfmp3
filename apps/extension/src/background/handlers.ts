import {
  ApiError,
  normaliseBaseUrl,
  PROBE_TIMEOUT_MS,
  type Api,
  type ServerConnection,
} from '@selfmp3/client/core'
import {
  DEFAULT_LOCAL_SERVER_URL,
  linkIdentity,
  youtubeWatchUrl,
  type ImportJob,
} from '@selfmp3/shared'
import { z } from 'zod'
import { BridgeError, type Handlers, type Status } from '../bridge.js'
import type { Cloud } from './cloud.js'
import { createRouter, type Route, type Router } from './connection.js'
import { LibraryCache } from './library.js'
import { serverApi, timedFetch } from './server.js'
import type { KeyValueStore } from './store.js'
import { readOptions, writeOptions } from './options.js'
import { recentImports, type RecentImport } from './recent.js'

/**
 * What the worker does with each request from a page (bridge.ts): everything
 * that talks to a server or the bucket, and nothing that draws.
 */

const SERVER_KEY = 'server'
const ServerConnectionSchema = z.object({ baseUrl: z.string(), token: z.string().nullable() })

/**
 * The library cache is keyed by which library it came from, and a cloud one has
 * no address. This stands in for it, and can never collide with a real address:
 * `normaliseBaseUrl` gives every typed-in server a scheme.
 */
const BUCKET: ServerConnection = { baseUrl: 'bucket', token: null }

/** As much of the watcher as the handlers use (watcher.ts). */
interface JobWatcher {
  add(jobs: readonly ImportJob[], label: string | null): Promise<void>
  seen(): Promise<void>
}

interface HandlerDeps {
  readonly store: KeyValueStore
  readonly fetch: typeof fetch
  /** Absent in the tests that are only about talking to a server. */
  readonly watcher?: JobWatcher
  /** The bucket. Absent in a test with no cloud in it; signing in then refuses. */
  readonly cloud?: Cloud
  /**
   * Which side answers, shared with the pill's channel so both read one
   * memoised route (`workerRouter`). Built here when a test leaves it out.
   */
  readonly router?: Router
  /** The clock Undo's time is kept by; a test's own. */
  readonly now?: () => number
}

/** Why Undo is not here for a link, in the words a page shows. */
const NOT_UNDOABLE =
  'Only a song added from here in the last hour can be undone here. Remove it in self.mp3.'

/**
 * The tags the last import went in with, by where it went (`baseUrl`, or the
 * bucket's). Tag ids are one side's or the other's, never both.
 */
const LAST_TAGS_KEY = 'last-tags'

const LastTagsSchema = z.record(z.array(z.number().int()))

async function lastTags(store: KeyValueStore): Promise<z.infer<typeof LastTagsSchema>> {
  const parsed = LastTagsSchema.safeParse(await store.read(LAST_TAGS_KEY))
  return parsed.success ? parsed.data : {}
}

async function lastTagsFor(store: KeyValueStore, identity: ServerConnection): Promise<number[]> {
  return (await lastTags(store))[identity.baseUrl] ?? []
}

async function rememberTags(
  store: KeyValueStore,
  identity: ServerConnection,
  tagIds: readonly number[],
): Promise<void> {
  await store.write(LAST_TAGS_KEY, { ...(await lastTags(store)), [identity.baseUrl]: [...tagIds] })
}

/** The server this extension imports through, if one was typed in. */
async function storedServer(store: KeyValueStore): Promise<ServerConnection | null> {
  const parsed = ServerConnectionSchema.safeParse(await store.read(SERVER_KEY))
  return parsed.success ? parsed.data : null
}

/** Where an import goes right now, worked out from what the worker keeps (connection.ts). */
export function workerRouter({
  store,
  fetch,
  cloud,
}: Pick<HandlerDeps, 'store' | 'fetch' | 'cloud'>): Router {
  return createRouter({
    typedServer: () => storedServer(store),
    signedIn: async () => (cloud ? (await cloud.session()) !== null : false),
    cloudServer: async () => (cloud ? cloud.server() : null),
    fetch: timedFetch(fetch, PROBE_TIMEOUT_MS),
  })
}

export function createHandlers({
  store,
  fetch,
  watcher,
  cloud,
  router = workerRouter({ store, fetch, cloud }),
  now = Date.now,
}: HandlerDeps): Handlers {
  const library = new LibraryCache(store)
  const recent = recentImports(store, now)

  /** Why a route with no way through has no way through, in the words a page shows. */
  function refuse(route: Route): BridgeError {
    if (route.mode === 'away') {
      return new BridgeError(
        `Nothing answered at ${route.connection.baseUrl}. Turn your server on, or sign in with Google so links can wait in your bucket.`,
        0,
      )
    }
    return new BridgeError('Connect the extension to your library in its options first.', 428)
  }

  /** Whichever side answers, and the API client for it. */
  async function answering(): Promise<{
    route: Route
    api: Api
    /** Which library the cache's contents are of. */
    identity: ServerConnection
  }> {
    const route = await router.route()
    if (route.mode === 'server') {
      return { route, api: serverApi(route.connection, fetch), identity: route.connection }
    }
    if (route.mode === 'bucket' && cloud) return { route, api: cloud.api, identity: BUCKET }
    throw refuse(route)
  }

  /** The server itself, for the things only it can do: reading a link, and the queue. */
  async function direct(): Promise<{ api: Api; identity: ServerConnection }> {
    const { route, api, identity } = await answering()
    if (route.mode !== 'server') {
      throw new BridgeError(
        'Your server has to be awake to read a link. Leave it in your bucket instead and it will be fetched when the server wakes.',
        0,
      )
    }
    return { api, identity }
  }

  /** The library or the account changed: what was cached about the old one goes. */
  async function forgetLibrary(): Promise<void> {
    await library.forget()
    router.forget()
  }

  function needsCloud(): Cloud {
    if (!cloud) throw new BridgeError('This build has no bucket to sign in to.', 501)
    return cloud
  }

  /**
   * Signed in to the bucket, whichever way the route happens to be pointing.
   *
   * A link may be left in the bucket while the server is awake — the popup
   * does not offer it, but a server that woke up between the popup drawing and
   * the button being pressed should leave what was already written alone.
   */
  async function bucket(): Promise<Cloud> {
    const side = needsCloud()
    if (!(await side.session())) {
      throw new BridgeError(
        'Sign in with Google in the options, and links can wait in your bucket while the server is off.',
        428,
      )
    }
    return side
  }

  /**
   * The import of this link this extension started lately, if Undo can reach
   * it now: not undone already, and through the same side it went through,
   * since its song's id is that side's.
   */
  async function undoTarget(
    url: string,
  ): Promise<{ started: RecentImport; api: Api; viaBucket: boolean } | null> {
    const started = await recent.find(url)
    if (!started || started.undone) return null
    const { route, api, identity } = await answering()
    if (identity.baseUrl !== started.where) return null
    return { started, api, viaBucket: route.mode === 'bucket' }
  }

  /** The songs an import of ours landed as: none while it is still on its way. */
  async function landedAs(started: RecentImport, api: Api): Promise<number[]> {
    if (started.jobId !== null) {
      const job = (await api.importQueue()).jobs.find(each => each.id === started.jobId)
      return job?.status === 'done' && job.songId !== null ? [job.songId] : []
    }
    if (started.uid !== null) {
      const request = (await api.cloudImports()).imports.find(each => each.uid === started.uid)
      return request?.state === 'done' ? request.songIds : []
    }
    return []
  }

  async function status(): Promise<Status> {
    const route = await router.route()
    const account = (await cloud?.session())?.me.email ?? null

    if (route.mode === 'server') {
      const server = { baseUrl: route.connection.baseUrl, typed: route.typed }
      try {
        const health = await serverApi(route.connection, fetch, PROBE_TIMEOUT_MS).health()
        return {
          mode: 'server',
          server,
          account,
          songCount: health.songCount ?? null,
          noServer: false,
        }
      } catch {
        return { mode: 'server', server, account, songCount: null, noServer: false }
      }
    }
    if (route.mode === 'bucket' && cloud) {
      try {
        const { songCount } = await cloud.api.libraryVersion()
        return { mode: 'bucket', server: null, account, songCount, noServer: route.noServer }
      } catch {
        return { mode: 'bucket', server: null, account, songCount: null, noServer: route.noServer }
      }
    }
    if (route.mode === 'away') {
      return {
        mode: 'away',
        server: { baseUrl: route.connection.baseUrl, typed: true },
        account,
        songCount: null,
        noServer: false,
      }
    }
    return { mode: 'none', server: null, account, songCount: null, noServer: false }
  }

  return {
    status,

    options: () => readOptions(store),
    setOptions: ({ useYouTubeSignIn }) => writeOptions(store, { useYouTubeSignIn }),

    async connect({ baseUrl, token }) {
      const address = normaliseBaseUrl(baseUrl)
      if (!address) {
        throw new BridgeError(
          `That doesn’t look like an address. Try ${DEFAULT_LOCAL_SERVER_URL}, or your server’s ts.net address.`,
          400,
        )
      }
      const candidate: ServerConnection = { baseUrl: address, token: token?.trim() || null }
      try {
        await serverApi(candidate, fetch, PROBE_TIMEOUT_MS).health()
      } catch {
        throw new BridgeError(
          `Nothing answered at ${address}. Is the self.mp3 server running, and can this computer reach it?`,
          0,
        )
      }
      // `/api/health` answers anyone. The library's version needs the token, so
      // it is what says whether the token is right.
      try {
        await serverApi(candidate, fetch).libraryVersion()
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          throw new BridgeError(
            candidate.token ? 'The server refused that token.' : 'That server needs its token.',
            401,
          )
        }
        throw error
      }
      await store.write(SERVER_KEY, candidate)
      await forgetLibrary()
      return status()
    },

    async disconnect() {
      await store.remove(SERVER_KEY)
      await forgetLibrary()
      return status()
    },

    /*
     * The worker writes the attempt down and says where to go; the options page
     * is what opens it. A worker suspended while Google is slow would lose the
     * code that comes back, and the page will not be (docs/features/browser-extension.md).
     */
    signIn: async () => ({ url: await needsCloud().beginSignIn() }),

    async claimSignIn({ code }) {
      const side = needsCloud()
      const signedIn = await side.claimSignIn(code)
      await forgetLibrary()
      // The first read of the bucket happens here, while the options page is
      // waiting on it, rather than in the first popup someone opens.
      await side.open(signedIn)
      return status()
    },

    async signOut() {
      await needsCloud().signOut()
      await forgetLibrary()
      return status()
    },

    async preview({ url }) {
      return (await direct()).api.importPreview(url)
    },

    async choices() {
      const { api, identity } = await answering()
      const [snapshot, last] = await Promise.all([
        library.get(identity, api),
        lastTagsFor(store, identity),
      ])
      const known = new Set(snapshot.tags.map(tag => tag.id))
      return {
        tags: snapshot.tags,
        // A tag deleted since is not offered back.
        lastTagIds: last.filter(id => known.has(id)),
      }
    },

    async createTag({ name }) {
      const { route, api } = await answering()
      const tag = await api.createTag({ name })
      // Sent now, as a link left in the bucket is: the worker may be stopped
      // before the replica's own timer fires.
      if (route.mode === 'bucket') await cloud?.flush().catch(() => undefined)
      // The kept tags are the old list; the next `choices` reads the new one.
      await library.forget()
      return tag
    },

    async songFor({ url }) {
      const key = linkIdentity(url)
      if (!key) return null
      const { api, identity } = await answering()
      return (await library.get(identity, api)).links[key] ?? null
    },

    // The same index as `songFor`, read once for a whole page of rows.
    async owned({ videoIds }) {
      const { api, identity } = await answering()
      const { links } = await library.get(identity, api)
      return {
        videoIds: videoIds.filter(id => {
          const key = linkIdentity(youtubeWatchUrl(id))
          return key !== null && key in links
        }),
      }
    },

    async enqueue({ request, label }) {
      const { api, identity } = await direct()
      const result = await api.importEnqueue(request)
      await rememberTags(store, identity, request.tagIds)
      // So each can be undone for a while, from the pill or the popup.
      await recent.rememberMany(
        result.jobs.map(job => ({
          url: job.url,
          started: { where: identity.baseUrl, jobId: job.id, uid: null },
        })),
      )
      // The badge and the notification are about what this extension started.
      await watcher?.add(result.jobs, label)
      return result
    },

    // Read plainly: the watcher and the pill ask through here too, and neither
    // is anyone looking at the queue. The popup's asking is `forPages`.
    async queue() {
      return (await direct()).api.importQueue()
    },

    async cancel({ id }) {
      return (await direct()).api.cancelImport(id)
    },

    async retry({ id }) {
      return (await direct()).api.retryImport(id)
    },

    async requestImport({ url, tagIds }) {
      const side = await bucket()
      // An import only ever tags; the bucket's request keeps its playlist field
      // for the app, and the extension leaves it empty.
      const made = await side.api.requestCloudImport({ url, tagIds, playlistId: null })
      await rememberTags(store, BUCKET, tagIds)
      await recent.remember(url, { where: BUCKET.baseUrl, jobId: null, uid: made.uid })
      /*
       * The replica's own flush is on a 1.5 s timer, and Chrome may stop this
       * worker before it fires — which would leave the link sitting in an
       * outbox nobody is waiting on. Sending it now is what makes "your server
       * takes it the next time it is awake" true.
       */
      await side.flush().catch(() => {
        // Still in the outbox, and sent on the next write or the next wake.
      })
      return made
    },

    async requests() {
      if (!cloud || !(await cloud.session())) return { imports: [] }
      return cloud.api.cloudImports()
    },

    async undoState({ url }) {
      if ((await recent.find(url))?.undone) return 'undone'
      const target = await undoTarget(url)
      if (!target) return 'none'
      return (await landedAs(target.started, target.api)).length > 0 ? 'available' : 'none'
    },

    /*
     * Out of the library on every device, as the app's Remove takes it: the
     * song was there for a minute and nobody meant it to stay. Not a trash it
     * could come back from, because nothing about it was the person's yet.
     */
    async undo({ url }) {
      const target = await undoTarget(url)
      if (!target) throw new BridgeError(NOT_UNDOABLE, 409)
      const songIds = await landedAs(target.started, target.api)
      if (songIds.length === 0) {
        throw new BridgeError('It is still on its way. Cancel it in the queue instead.', 409)
      }
      await target.api.bulkDeleteSongs({ songIds })
      if (target.viaBucket) {
        // Sent now: the worker may be stopped before the replica's timer fires.
        await cloud?.flush().catch(() => undefined)
      }
      await recent.undone(url)
      // The link index still has the song in it until it is read again.
      await library.forget()
      return { ok: true as const }
    },

    async cancelRequest({ uid }) {
      const side = await bucket()
      const answer = await side.api.cancelCloudImport(uid)
      await side.flush().catch(() => {
        // Sent with the next write, or the next time the network comes back.
      })
      return answer
    },
  }
}

/**
 * The handlers as the extension's own pages get them (bridge.ts, `serve`).
 *
 * A page asking for the queue is someone looking at it, so a failure the badge
 * was holding up has been seen. That has to be said here and not in `queue`
 * itself: the watcher reads the queue through the same handler on every tick,
 * and the pill on every YouTube page does too, and a `!` either of them could
 * clear would last one poll rather than until the popup is opened.
 */
export function forPages(handlers: Handlers, watcher: JobWatcher | undefined): Handlers {
  return {
    ...handlers,
    async queue(request) {
      void watcher?.seen().catch(() => {
        // The badge keeps its `!` until the next look; the queue is still read.
      })
      return handlers.queue(request)
    },
  }
}

/** The words for no server answering, whichever way it was found out. */
const NOT_ANSWERING = 'Your server isn’t answering.'

/** Any failure, in words a page can show. */
export function explain(error: unknown): { message: string; status: number } {
  if (error instanceof BridgeError) return { message: error.message, status: error.status }
  if (error instanceof ApiError) {
    if (error.isOffline) return { message: NOT_ANSWERING, status: 0 }
    if (error.status === 401) {
      return {
        message: 'Your server refused the extension’s token. Set it again in the options.',
        status: 401,
      }
    }
    return { message: error.message, status: error.status }
  }
  return {
    message: error instanceof Error ? error.message : 'Something went wrong.',
    status: 500,
  }
}

/**
 * Any failure, as the pill is told it (bridge.ts, `servePage`). A content
 * script is treated as the YouTube page it runs in and never learns the
 * server's address, so a refusal that names one — a typed-in server that is
 * asleep — is said the way any server not answering is.
 */
export function explainToPage(error: unknown): { message: string; status: number } {
  const explained = explain(error)
  return explained.status === 0 ? { message: NOT_ANSWERING, status: 0 } : explained
}
