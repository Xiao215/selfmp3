import { prefs } from '../ports/prefs'
import { createValueStore } from '../state/valueStore.model'
import { useValueStore } from '../state/useValueStore'

/**
 * Whether loud and quiet songs are played at a similar level: a preference of
 * this device, as crossfade is (`crossfadePref.ts`).
 *
 * On by default so a library that mixes quiet acoustic tracks, YouTube rips
 * and loud masters sounds consistent out of the box. Kept locally because it
 * drives this device's engine directly, flips immediately while a song is
 * playing, and needs no server.
 */

const KEY = 'matchVolume'

function read(): boolean {
  const stored = prefs.get(KEY)
  return stored === null ? true : stored !== '0'
}

const store = createValueStore(read())

export function setMatchVolume(enabled: boolean): void {
  prefs.set(KEY, enabled ? '1' : '0')
  store.set(enabled)
}

/** Whether playback on this device levels songs to a common loudness. */
export function useMatchVolume(): boolean {
  return useValueStore(store)
}
