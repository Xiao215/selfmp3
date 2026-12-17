import { decodeBucketText } from '@selfmp3/shared'
import type { CloudPlatform, DeviceStore, TextCache } from '@selfmp3/replica'
import { CLOUD_FILES_CACHE, PLAYED_CACHE } from '../../sw/names'
import { appPath } from './appPath'
import { cloudFetch } from './cloudFetch'
import { desktop } from './desktop/bridge'
import { deviceModel } from './device'
import { doormanUrl } from './doormanUrl'
import { refreshPlayed } from './playedCopies'
import { sharedServerUrl } from './sharedServerUrl'
import { signInReturnUrl } from './signInReturn'
import {
  deleteStored,
  deleteStoredPrefix,
  readStored,
  updateStored,
  writeStored,
} from './idbStore.web'

/**
 * What a browser gives `@selfmp3/replica` (packages/replica/src/platform.ts).
 *
 * The phone's store writes files through expo-file-system, which a browser
 * does not have; using it there throws on the first write, so signing in to
 * the cloud in a browser needs its own store instead.
 */

const store: DeviceStore = {
  read: key => readStored(key),
  write: (key, value) => writeStored(key, value),
  remove: async key => {
    try {
      await deleteStored(key)
    } catch {
      // Nothing stored, or a private window with no storage to speak of.
    }
  },
  // One IndexedDB transaction, because two tabs share this origin: a read and
  // a later write could otherwise hand out one log sequence number twice.
  update: (key, change) => updateStored(key, change),
}

/** Lyrics, in the Cache API (`CLOUD_FILES_CACHE`): out of IndexedDB, which the replica fills. */
const cacheApiTextCache: TextCache = {
  has: async key => {
    if (typeof caches === 'undefined') return false
    const cache = await caches.open(CLOUD_FILES_CACHE)
    return (await cache.match(appPath(`cloud-files/${key}`))) !== undefined
  },
  read: async key => {
    if (typeof caches === 'undefined') return null
    const cache = await caches.open(CLOUD_FILES_CACHE)
    const cached = await cache.match(appPath(`cloud-files/${key}`))
    return cached ? cached.text() : null
  },
  write: async (key, text) => {
    if (typeof caches === 'undefined') return
    const cache = await caches.open(CLOUD_FILES_CACHE)
    await cache.put(
      appPath(`cloud-files/${key}`),
      new Response(text, { headers: { 'Content-Type': 'text/plain' } }),
    )
  },
  // Signing out: the words go, and so do the songs the service worker kept
  // for having played them — another account's library is not this one's.
  clear: async () => {
    if (typeof caches === 'undefined') return
    await Promise.all([caches.delete(CLOUD_FILES_CACHE), caches.delete(PLAYED_CACHE)])
    await refreshPlayed()
  },
}

/** The installed app's lyrics, in IndexedDB beside the replica. */
const TEXT_PREFIX = 'cloud-files/'

const indexedDbTextCache: TextCache = {
  has: async key => typeof (await readStored(`${TEXT_PREFIX}${key}`)) === 'string',
  read: async key => {
    const stored = await readStored(`${TEXT_PREFIX}${key}`)
    return typeof stored === 'string' ? stored : null
  },
  write: (key, text) => writeStored(`${TEXT_PREFIX}${key}`, text),
  clear: () => deleteStoredPrefix(TEXT_PREFIX),
}

/*
 * The Cache API takes only http and https requests. The installed desktop app's
 * page is at `app://selfmp3`, where `cache.match` quietly finds nothing and
 * `cache.put` throws "Request scheme 'app' is unsupported" — and that throw,
 * after the words had already come down from the bucket, is what showed "Lyrics
 * need your library — reconnect" on a Mac that was online the whole time.
 */
const textCache: TextCache =
  typeof window !== 'undefined' && /^https?:$/.test(window.location.protocol)
    ? cacheApiTextCache
    : indexedDbTextCache

/**
 * The tabs of this browser saying to each other that the outbox they share
 * changed. Null where there is no BroadcastChannel; the installed app has one
 * window, and tells nobody.
 */
const outboxChannel =
  typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('selfmp3-outbox')

export const cloudPlatform: CloudPlatform = {
  doormanUrl,
  sharedServerUrl,
  store,
  fetch: cloudFetch,
  randomBytes: into => crypto.getRandomValues(into),

  /**
   * Back to Welcome, under this build's base. A tab can be returned
   * to, so the doorman sends Google back here with the code in the fragment,
   * where the screen reads it, rather than showing it to be typed.
   *
   * The installed app is returned to by scheme instead. It uses the phone's
   * `selfmp3://welcome`, which the doorman's `safeReturn` already allows and
   * which therefore needs nothing deployed — and the sign-in itself opens in
   * the person's own browser, because Google refuses an embedded window and
   * because a browser that already knows them is one fewer password typed.
   */
  returnUrl: signInReturnUrl('welcome'),
  openSignIn: url => (desktop ? desktop.openExternal(url) : window.location.assign(url)),

  deviceKind: deviceModel(),

  onWake: run => {
    window.addEventListener('online', run)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') run()
    })
  },

  ...(outboxChannel
    ? {
        outboxNews: {
          tell: () => outboxChannel.postMessage('changed'),
          hear: run => outboxChannel.addEventListener('message', run),
        },
      }
    : {}),

  decodeText: decodeBucketText,

  textCache,
  warn: message => console.warn(`self.mp3: ${message}`),
}
