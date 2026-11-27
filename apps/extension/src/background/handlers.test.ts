import { ApiError } from '@selfmp3/client/core'
import { IDLE_PACING, type CloudServer, type ImportJob } from '@selfmp3/shared'
import { describe, expect, it } from 'vitest'
import { fixtureLibrary, HELLO_URL, IDOL_URL, memoryStore } from '../../verify/fixtures.js'
import { BridgeError } from '../bridge.js'
import { createHandlers, explain, explainToPage, forPages } from './handlers.js'
import { createPageHandler } from './pill.js'
import type { Cloud } from './cloud.js'
import { createWatcher } from './watcher.js'

const library = fixtureLibrary()

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** One import that did not make it, for the queue the fake server answers with. */
const failedJob: ImportJob = {
  id: 'job-1',
  url: IDOL_URL,
  status: 'error',
  step: 'downloading',
  progress: null,
  title: 'Idol',
  artist: 'YOASOBI',
  album: '',
  thumbnail: null,
  duration: 213,
  error: 'Video unavailable',
  songId: null,
  attempts: 1,
  tagIds: [],
  createdAt: '2026-09-15 12:00:00',
  updatedAt: '2026-09-15 12:00:30',
}

/** A server in a function: health for anyone, everything else for the token. */
function fakeServer(token: string | null) {
  const calls: string[] = []
  const tags = [...library.tags]
  let version = 1
  const fetchImpl = (input: string, init: RequestInit = {}) => {
    const url = new URL(input)
    const route = `${init.method ?? 'GET'} ${url.pathname}`
    calls.push(route)
    if (url.hostname === 'asleep.example') return Promise.reject(new TypeError('fetch failed'))
    const headers = (init.headers ?? {}) as Record<string, string>
    const authorised = token === null || headers['Authorization'] === `Bearer ${token}`
    if (route === 'GET /api/health') {
      return Promise.resolve(
        json(200, {
          ok: true,
          version: 'test',
          serverId: 'the-server',
          uptimeSeconds: 1,
          songCount: 2,
        }),
      )
    }
    if (!authorised)
      return Promise.resolve(json(401, { error: 'invalid token', code: 'unauthorized' }))
    switch (route) {
      case 'GET /api/library/version':
        return Promise.resolve(json(200, { version, songCount: library.songs.length }))
      case 'GET /api/library':
        return Promise.resolve(json(200, { ...library, tags }))
      case 'GET /api/import/queue':
        return Promise.resolve(
          json(200, {
            jobs: [failedJob],
            active: 0,
            queued: 0,
            done: 0,
            pacing: IDLE_PACING,
            run: null,
          }),
        )
      case 'POST /api/import/enqueue': {
        const request = JSON.parse(String(init.body)) as { tagIds: number[] }
        const job = { ...failedJob, id: 'job-2', status: 'queued', step: 'waiting', error: null }
        return Promise.resolve(
          json(200, {
            jobs: [{ ...job, tagIds: request.tagIds }],
            skipped: 0,
            playlistId: null,
            device: null,
          }),
        )
      }
      case 'POST /api/tags': {
        const { name } = JSON.parse(String(init.body)) as { name: string }
        const made = { id: tags.length + 1, name, hue: 200, songCount: 0 }
        tags.push(made)
        version += 1
        return Promise.resolve(json(200, made))
      }
      default:
        return Promise.resolve(json(404, { error: 'not found', code: 'not_found' }))
    }
  }
  return { fetch: fetchImpl as unknown as typeof fetch, calls }
}

describe('connecting', () => {
  it('makes a usable address of what was typed, and keeps its token', async () => {
    const store = memoryStore()
    const handlers = createHandlers({ store, fetch: fakeServer('secret').fetch })
    const status = await handlers.connect({
      type: 'connect',
      baseUrl: 'localhost:4600',
      token: ' secret ',
    })
    expect(status).toEqual({
      mode: 'server',
      server: { baseUrl: 'http://localhost:4600', typed: true },
      account: null,
      songCount: 2,
      noServer: false,
    })
    expect(await store.read('server')).toEqual({
      baseUrl: 'http://localhost:4600',
      token: 'secret',
    })
  })

  it('refuses a bad address, a server that is not there and a wrong token, and keeps nothing', async () => {
    const store = memoryStore()
    const handlers = createHandlers({ store, fetch: fakeServer('secret').fetch })
    const connect = (baseUrl: string, token: string | null) =>
      handlers.connect({ type: 'connect', baseUrl, token })

    await expect(connect('not an address', null)).rejects.toMatchObject({ status: 400 })
    await expect(connect('https://asleep.example', null)).rejects.toMatchObject({ status: 0 })
    await expect(connect('http://localhost:4600', 'wrong')).rejects.toMatchObject({
      status: 401,
      message: 'The server refused that token.',
    })
    await expect(connect('http://localhost:4600', null)).rejects.toMatchObject({
      status: 401,
      message: 'That server needs its token.',
    })
    expect(await store.read('server')).toBeNull()
  })

  it('says a stored server is away when it does not answer, and there is no account to fall back on', async () => {
    const store = memoryStore()
    await store.write('server', { baseUrl: 'https://asleep.example', token: null })
    const handlers = createHandlers({ store, fetch: fakeServer(null).fetch })
    expect(await handlers.status({ type: 'status' })).toEqual({
      mode: 'away',
      server: { baseUrl: 'https://asleep.example', typed: true },
      account: null,
      songCount: null,
      noServer: false,
    })
  })

  it('has nowhere to import to with neither an address nor an account', async () => {
    const handlers = createHandlers({ store: memoryStore(), fetch: fakeServer(null).fetch })
    expect(await handlers.status({ type: 'status' })).toEqual({
      mode: 'none',
      server: null,
      account: null,
      songCount: null,
      noServer: false,
    })
    await expect(handlers.signIn({ type: 'signIn' })).rejects.toBeInstanceOf(BridgeError)
  })
})

describe('asking about a link', () => {
  async function connected() {
    const store = memoryStore()
    const server = fakeServer(null)
    const handlers = createHandlers({ store, fetch: server.fetch })
    await handlers.connect({ type: 'connect', baseUrl: 'http://localhost:4600', token: null })
    return { handlers, calls: server.calls }
  }

  it('finds a song already imported by its video, reading the library once', async () => {
    const { handlers, calls } = await connected()
    expect(
      await handlers.songFor({ type: 'songFor', url: 'https://youtu.be/YQHsXMglC9A' }),
    ).toMatchObject({
      title: 'Hello',
      playCount: 41,
    })
    expect(await handlers.songFor({ type: 'songFor', url: HELLO_URL })).toMatchObject({ id: 1 })
    expect(await handlers.songFor({ type: 'songFor', url: IDOL_URL })).toBeNull()
    expect(await handlers.songFor({ type: 'songFor', url: 'https://example.com/' })).toBeNull()
    expect(calls.filter(call => call === 'GET /api/library')).toHaveLength(1)
  })

  it('says which of a page of videos are yours, reading the library once', async () => {
    const { handlers, calls } = await connected()
    expect(
      await handlers.owned({ type: 'owned', videoIds: ['YQHsXMglC9A', 'ZRtdQ81jPUQ'] }),
    ).toEqual({ videoIds: ['YQHsXMglC9A'] })
    expect(await handlers.owned({ type: 'owned', videoIds: [] })).toEqual({ videoIds: [] })
    expect(calls.filter(call => call === 'GET /api/library')).toHaveLength(1)
  })

  it('offers the tags — never a playlist', async () => {
    const { handlers } = await connected()
    const choices = await handlers.choices({ type: 'choices' })
    expect(choices.tags.map(tag => tag.name)).toEqual(['new', 'j-pop'])
    expect(choices).not.toHaveProperty('playlists')
  })

  it('remembers the tags an import went in with, and offers them for the next', async () => {
    const { handlers } = await connected()
    expect((await handlers.choices({ type: 'choices' })).lastTagIds).toEqual([])
    await handlers.enqueue({
      type: 'enqueue',
      request: {
        items: [
          {
            url: IDOL_URL,
            title: 'Idol',
            artist: 'YOASOBI',
            album: '',
            thumbnail: null,
            duration: 213,
          },
        ],
        tagIds: [2, 99],
        playlistId: null,
        createPlaylistName: null,
      },
      label: null,
    })
    // A tag the library no longer has (99) is not offered back.
    expect((await handlers.choices({ type: 'choices' })).lastTagIds).toEqual([2])
  })

  it('makes a new tag, and offers it the next time the tags are asked for', async () => {
    const { handlers } = await connected()
    await handlers.choices({ type: 'choices' })
    const made = await handlers.createTag({ type: 'createTag', name: 'city pop' })
    expect(made).toMatchObject({ id: 3, name: 'city pop' })
    const choices = await handlers.choices({ type: 'choices' })
    expect(choices.tags.map(tag => tag.name)).toEqual(['new', 'j-pop', 'city pop'])
  })

  it('asks for a server before it looks anything up', async () => {
    const handlers = createHandlers({ store: memoryStore(), fetch: fakeServer(null).fetch })
    await expect(handlers.preview({ type: 'preview', url: IDOL_URL })).rejects.toBeInstanceOf(
      BridgeError,
    )
  })
})

describe('the queue', () => {
  it('clears the badge’s ! when a page asks, and not when the watcher does', async () => {
    const store = memoryStore()
    const badges: string[] = []
    // Wired as index.ts wires them: the watcher reads the queue through the
    // handlers it is a dependency of.
    const watcher = createWatcher({
      store,
      queue: () => handlers.queue({ type: 'queue' }),
      badge: text => {
        badges.push(text)
      },
      notify: () => undefined,
    })
    const handlers = createHandlers({ store, fetch: fakeServer(null).fetch, watcher })
    await handlers.connect({ type: 'connect', baseUrl: 'http://localhost:4600', token: null })

    await watcher.add([{ ...failedJob, status: 'running' }], null)
    await watcher.tick()
    expect(badges.at(-1)).toBe('!')
    await watcher.tick()
    expect(badges.at(-1)).toBe('!')

    // The pill's channel reads the queue the plain way too.
    await handlers.queue({ type: 'queue' })
    expect(badges.at(-1)).toBe('!')

    await forPages(handlers, watcher).queue({ type: 'queue' })
    expect(badges.at(-1)).toBe('')
  })
})

describe('explain', () => {
  it('puts every failure in words a page can show', () => {
    expect(explain(new ApiError(0, 'fetch failed', 'offline'))).toEqual({
      message: 'Your server isn’t answering.',
      status: 0,
    })
    expect(explain(new ApiError(401, 'invalid token'))).toMatchObject({ status: 401 })
    expect(explain(new ApiError(422, 'This video is private.'))).toEqual({
      message: 'This video is private.',
      status: 422,
    })
    expect(explain(new BridgeError('Connect first.', 428))).toEqual({
      message: 'Connect first.',
      status: 428,
    })
    expect(explain('odd')).toEqual({ message: 'Something went wrong.', status: 500 })
  })
})

describe('explainToPage', () => {
  it('never tells a YouTube page the address of a server that is asleep', async () => {
    const store = memoryStore()
    await store.write('server', { baseUrl: 'https://asleep.example', token: null })
    const handlers = createHandlers({ store, fetch: fakeServer(null).fetch })
    const asked = createPageHandler(handlers, async () => 'away')
    const refusal: unknown = await asked({ type: 'pillState', url: IDOL_URL }).catch(
      (error: unknown) => error,
    )

    // The popup and the options page are the extension's own, and name it.
    expect(explain(refusal).message).toContain('asleep.example')
    expect(explainToPage(refusal)).toEqual({ message: 'Your server isn’t answering.', status: 0 })
  })

  it('passes on what a server said about the link', () => {
    expect(explainToPage(new ApiError(422, 'This video is private.'))).toEqual({
      message: 'This video is private.',
      status: 422,
    })
  })
})

describe('from the bucket', () => {
  it('offers the bucket’s tags', async () => {
    // This device's copy of the library answers, with no server asked.
    const api = {
      libraryVersion: () => Promise.resolve({ version: 1, songCount: library.songs.length }),
      library: () => Promise.resolve(library),
    } as unknown as Cloud['api']
    const handlers = createHandlers({
      store: memoryStore(),
      fetch: fakeServer(null).fetch,
      cloud: { api } as unknown as Cloud,
      router: {
        route: () => Promise.resolve({ mode: 'bucket', noServer: false }),
        forget: () => undefined,
      },
    })
    const choices = await handlers.choices({ type: 'choices' })
    expect(choices.tags.map(tag => tag.name)).toEqual(library.tags.map(tag => tag.name))
  })
})

describe('a bucket that names no server', () => {
  /** Signed in, with a copy of the library whose snapshot names `server`. */
  function signedIn(server: CloudServer | null): Cloud {
    const api = {
      libraryVersion: () => Promise.resolve({ version: 1, songCount: library.songs.length }),
    } as unknown as Cloud['api']
    return {
      api,
      session: () => Promise.resolve({ me: { email: 'friend@example.com' } }),
      server: () => Promise.resolve(server),
    } as unknown as Cloud
  }

  it('leaves the link in the bucket and joins nothing: the app joins the shared server', async () => {
    const { fetch, calls } = fakeServer(null)
    const handlers = createHandlers({ store: memoryStore(), fetch, cloud: signedIn(null) })
    expect(await handlers.status({ type: 'status' })).toEqual({
      mode: 'bucket',
      server: null,
      account: 'friend@example.com',
      songCount: library.songs.length,
      noServer: true,
    })
    // Not the shared server's join, nor anything else: no address was named.
    expect(calls).toEqual([])
  })

  it('is only waiting for the server when the bucket names one that is asleep', async () => {
    const asleep: CloudServer = {
      id: 'the-server',
      addresses: ['https://asleep.example'],
      token: 'from-the-snapshot',
    }
    const handlers = createHandlers({
      store: memoryStore(),
      fetch: fakeServer(null).fetch,
      cloud: signedIn(asleep),
    })
    expect(await handlers.status({ type: 'status' })).toMatchObject({
      mode: 'bucket',
      noServer: false,
    })
  })
})

describe('undo', () => {
  /**
   * A server whose one import lands when the test says, as song 42, and that
   * writes down what it is asked to remove.
   */
  async function importedHere(clock = { now: 0 }) {
    let landed = false
    const removed: unknown[] = []
    const fetchImpl = (input: string, init: RequestInit = {}) => {
      const route = `${init.method ?? 'GET'} ${new URL(input).pathname}`
      const job: ImportJob = {
        ...failedJob,
        id: 'job-2',
        error: null,
        status: landed ? 'done' : 'queued',
        step: landed ? 'finished' : 'waiting',
        songId: landed ? 42 : null,
      }
      switch (route) {
        case 'GET /api/health':
          return Promise.resolve(
            json(200, { ok: true, version: 't', serverId: 's', uptimeSeconds: 1, songCount: 2 }),
          )
        case 'GET /api/library/version':
          return Promise.resolve(json(200, { version: 1, songCount: library.songs.length }))
        case 'GET /api/library':
          return Promise.resolve(json(200, library))
        case 'POST /api/import/enqueue':
          return Promise.resolve(
            json(200, { jobs: [job], skipped: 0, playlistId: null, device: null }),
          )
        case 'GET /api/import/queue':
          return Promise.resolve(
            json(200, {
              jobs: [job],
              active: 0,
              queued: 1,
              done: 0,
              pacing: IDLE_PACING,
              run: null,
            }),
          )
        case 'POST /api/songs/bulk/delete':
          removed.push(JSON.parse(String(init.body)))
          return Promise.resolve(json(200, { removed: 1, failed: [] }))
        default:
          return Promise.resolve(json(404, { error: 'not found', code: 'not_found' }))
      }
    }
    const store = memoryStore()
    const handlers = createHandlers({
      store,
      fetch: fetchImpl as unknown as typeof fetch,
      now: () => clock.now,
    })
    await handlers.connect({ type: 'connect', baseUrl: 'http://localhost:4600', token: null })
    await handlers.enqueue({
      type: 'enqueue',
      request: {
        items: [
          {
            url: IDOL_URL,
            title: 'Idol',
            artist: 'YOASOBI',
            album: '',
            duration: 213,
            thumbnail: null,
            alreadyHave: false,
            waitingToUpload: false,
            inQueue: false,
          },
        ],
        tagIds: [],
        playlistId: null,
        createPlaylistName: null,
      },
      label: null,
    })
    return { handlers, removed, land: () => (landed = true), clock }
  }

  it('takes a song this extension imported back out, once it has landed', async () => {
    const { handlers, removed, land } = await importedHere()
    expect(await handlers.undoState({ type: 'undoState', url: IDOL_URL })).toBe('none')
    await expect(handlers.undo({ type: 'undo', url: IDOL_URL })).rejects.toThrow('on its way')
    land()
    // Any form of the link is the same video.
    const music = 'https://music.youtube.com/watch?v=ZRtdQ81jPUQ&list=RDAMVM'
    expect(await handlers.undoState({ type: 'undoState', url: music })).toBe('available')
    expect(await handlers.undo({ type: 'undo', url: music })).toEqual({ ok: true })
    expect(removed).toEqual([{ songIds: [42] }])
    // Once only, and remembered as undone.
    expect(await handlers.undoState({ type: 'undoState', url: IDOL_URL })).toBe('undone')
    await expect(handlers.undo({ type: 'undo', url: IDOL_URL })).rejects.toBeInstanceOf(BridgeError)
  })

  it('never removes a song it did not import, or one past the hour', async () => {
    const { handlers, removed, land, clock } = await importedHere()
    land()
    await expect(handlers.undo({ type: 'undo', url: HELLO_URL })).rejects.toBeInstanceOf(
      BridgeError,
    )
    clock.now = 60 * 60_000
    expect(await handlers.undoState({ type: 'undoState', url: IDOL_URL })).toBe('none')
    await expect(handlers.undo({ type: 'undo', url: IDOL_URL })).rejects.toThrow('last hour')
    expect(removed).toEqual([])
  })

  it('has the pill offer Undo once the song is in, and offer the song again after', async () => {
    const { handlers, removed, land } = await importedHere()
    const page = createPageHandler(handlers, () => Promise.resolve('server'))
    land()
    expect(await page({ type: 'pillState', url: IDOL_URL })).toMatchObject({
      state: 'added',
      undoable: true,
    })
    expect(await page({ type: 'pillUndo', url: IDOL_URL })).toMatchObject({ state: 'idle' })
    expect(removed).toEqual([{ songIds: [42] }])
    // The finished job is still in the queue; the pill offers the song again all the same.
    expect(await page({ type: 'pillState', url: IDOL_URL })).toMatchObject({ state: 'idle' })
    // A song in the library this extension did not put there stays out of reach.
    expect(await page({ type: 'pillState', url: HELLO_URL })).toMatchObject({ state: 'have' })
    await expect(page({ type: 'pillUndo', url: HELLO_URL })).rejects.toThrow('last hour')
  })

  it('records a batch enqueue in one store update with one timestamp', async () => {
    const base = memoryStore()
    let updates = 0
    const store = {
      ...base,
      update: (key: string, change: (current: unknown) => unknown) => {
        if (key === 'recent-imports') updates += 1
        return base.update(key, change)
      },
    }
    let ticks = 1_000
    const jobs: ImportJob[] = [
      { ...failedJob, id: 'j1', url: IDOL_URL, status: 'done', step: 'finished', songId: 10 },
      { ...failedJob, id: 'j2', url: HELLO_URL, status: 'done', step: 'finished', songId: 11 },
    ]
    const fetchImpl = (input: string) => {
      const path = new URL(input).pathname
      if (path === '/api/health') {
        return Promise.resolve(
          json(200, { ok: true, version: 't', serverId: 's', uptimeSeconds: 1, songCount: 2 }),
        )
      }
      if (path === '/api/library/version') {
        return Promise.resolve(json(200, { version: 1, songCount: 2 }))
      }
      if (path === '/api/import/enqueue') {
        return Promise.resolve(json(200, { jobs, skipped: 0, playlistId: null, device: null }))
      }
      if (path === '/api/import/queue') {
        return Promise.resolve(
          json(200, { jobs, active: 0, queued: 0, done: 2, pacing: IDLE_PACING, run: null }),
        )
      }
      return Promise.resolve(json(404, { error: 'not found', code: 'not_found' }))
    }
    const handlers = createHandlers({
      store,
      fetch: fetchImpl as unknown as typeof fetch,
      now: () => (ticks += 1),
    })
    await handlers.connect({ type: 'connect', baseUrl: 'http://localhost:4600', token: null })
    await handlers.enqueue({
      type: 'enqueue',
      request: { items: [], tagIds: [], playlistId: null, createPlaylistName: null },
      label: 'List',
    })
    expect(updates).toBe(1)
    expect(await handlers.undoState({ type: 'undoState', url: IDOL_URL })).toBe('available')
    expect(await handlers.undoState({ type: 'undoState', url: HELLO_URL })).toBe('available')
  })
})
