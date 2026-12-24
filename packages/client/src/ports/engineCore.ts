import { clamp, clamp01 } from '@selfmp3/shared'

import type { EngineState, EngineWiring } from './engine.js'

/**
 * What both engines do the same way, whatever makes the sound.
 *
 * The phone's engine (track-player) and the browser's (two `<audio>`
 * elements) had each written their own state, listeners and wiring, and the
 * rules on top of them drifted: the browser learned that moving the level
 * unmutes a week before the phone did, and that a song with nowhere to play
 * from has to stop the one before it, which the phone never learned. The
 * bookkeeping and those rules live here once; an engine keeps only what its
 * platform makes it do.
 */

/** Nothing loaded, at full level. */
const IDLE_ENGINE_STATE: EngineState = {
  playing: false,
  currentTime: 0,
  duration: 0,
  volume: 1,
  muted: false,
  stalled: false,
  error: null,
}

/** No queue owner yet: every question the engine asks goes unanswered. */
const UNWIRED: EngineWiring = {
  onTrackEnd: null,
  nextTrackId: null,
  streamUrl: null,
  streamHeaders: null,
  trackMetadata: null,
  trackLoudness: null,
  onProgress: null,
}

/**
 * An engine's state, who is listening to it, and who it answers to.
 *
 * Held by each engine as a private member rather than inherited: an engine's
 * own fields stay private to it, and this is the whole of what is shared.
 */
export class EngineHub {
  #state: EngineState = IDLE_ENGINE_STATE
  readonly #listeners = new Set<(state: EngineState) => void>()
  #wiring: EngineWiring = UNWIRED

  get state(): EngineState {
    return this.#state
  }

  /** Whoever owns the queue, as handed over through `connect`. */
  get wiring(): EngineWiring {
    return this.#wiring
  }

  subscribe(listener: (state: EngineState) => void): () => void {
    this.#listeners.add(listener)
    listener(this.#state)
    return () => this.#listeners.delete(listener)
  }

  /**
   * Nothing changed, nobody told. Progress arrives every tick and a player
   * repeats its own state, and each notify is a render of the provider.
   */
  patch(change: Partial<EngineState>): void {
    let changed = false
    for (const [key, value] of Object.entries(change)) {
      if (this.#state[key as keyof EngineState] !== value) {
        changed = true
        break
      }
    }
    if (!changed) return
    this.#state = { ...this.#state, ...change }
    for (const listener of this.#listeners) listener(this.#state)
  }

  /** See `PlaybackEngine.connect`. */
  connect(wiring: Partial<EngineWiring>): () => void {
    const previous = this.#wiring
    this.#wiring = { ...previous, ...wiring }
    return () => {
      this.#wiring = previous
    }
  }

  /** Destroyed: nobody is told anything again. */
  close(): void {
    this.#listeners.clear()
  }
}

/**
 * A new level, and whether that leaves the sound muted.
 *
 * Moving the level unmutes, unless it is moved to nothing — so a key or a
 * slider means the same on every device. Decided before the platform is told:
 * told from the old flag, a level set while muted was drawn as unmuted and
 * played as silence.
 */
export function volumeChange(
  state: Pick<EngineState, 'muted'>,
  level: number,
): Pick<EngineState, 'volume' | 'muted'> {
  const volume = clamp01(level)
  return { volume, muted: volume === 0 ? state.muted : false }
}

/** Target integrated loudness for Match volume, in LUFS (Apple Sound Check level). */
export const MATCH_VOLUME_TARGET_LUFS = -16
/**
 * Assumed integrated loudness for songs without a measured value yet (fresh
 * imports or a friend's room track): a gentle −4 dB cut keeps them close to
 * leveled songs instead of jumping louder.
 */
export const UNANALYSED_LOUDNESS_LUFS = -12
/** Deepest attenuation applied, in dB, as a guardrail against outlier readings. */
const MIN_MATCH_GAIN_DB = -18

/**
 * Linear gain (0–1) for a song under Match volume.
 *
 * Attenuate-only: loud masters are turned down toward `MATCH_VOLUME_TARGET_LUFS`
 * and quiet tracks stay at unity (`1`), so playback never clips, needs no Web
 * Audio graph, and behaves identically across web, desktop and phones.
 */
export function loudnessGain(loudnessLufs: number | null | undefined, enabled: boolean): number {
  if (!enabled) return 1
  const lufs =
    typeof loudnessLufs === 'number' && Number.isFinite(loudnessLufs)
      ? loudnessLufs
      : UNANALYSED_LOUDNESS_LUFS
  const db = clamp(MATCH_VOLUME_TARGET_LUFS - lufs, MIN_MATCH_GAIN_DB, 0)
  return db === 0 ? 1 : 10 ** (db / 20)
}

/** What the platform should actually play at, after any per-song loudness gain. */
export function audibleLevel(state: Pick<EngineState, 'volume' | 'muted'>, gain = 1): number {
  return state.muted ? 0 : clamp01(state.volume * clamp01(gain))
}

/**
 * A song this device has nowhere to play from: no copy, and neither the bucket
 * nor a server answering here. Said as an error the provider recovers from,
 * and not playing — the song before it has been stopped, or it would sound on
 * under the next song's name while the provider retries from its position.
 * The words are the app's (they name the song and this device), so each
 * engine hands them in.
 */
export function unplayableState(error: string): Partial<EngineState> {
  return {
    error,
    playing: false,
    stalled: false,
  }
}

/**
 * The song to line up behind the one sounding, for a gapless or crossfaded
 * handover, or null for none.
 *
 * Never the song that is sounding: repeat-one plays it again by going back to
 * the top, and a second copy of it lined up behind would start without the
 * song ever being said to end — no play counted, no "end of this song" sleep.
 */
export function lookaheadId(nextId: number | null, currentId: number | null): number | null {
  return nextId === currentId ? null : nextId
}
