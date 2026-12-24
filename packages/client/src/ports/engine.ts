/**
 * `PlaybackEngine` — what makes a sound, on whichever device this is.
 *
 * Two implementations, neither of which belongs in this package: the browser's
 * is two `<audio>` elements with a Web Audio analyser and a crossfade, and the
 * phone's is react-native-track-player driving a native queue and the lock
 * screen. This is the surface `PlayerProvider` is written against so there is
 * one of it rather than the two that exist today.
 *
 * Derived from years of real behaviour — gapless handover, crossfade, a
 * lock-screen card — rather than designed fresh: inventing a tidier shape
 * here would mean discovering at integration time which parts of that
 * behaviour the shape could not express. The state object was already free of
 * DOM types; only `analyser()` was not, and that is handled below.
 */

/** Everything a screen can ask about what is currently sounding. */
export interface EngineState {
  readonly playing: boolean
  readonly currentTime: number
  readonly duration: number
  readonly volume: number
  readonly muted: boolean
  /** Waiting on the network mid-song, which the UI shows differently to paused. */
  readonly stalled: boolean
  readonly error: string | null
}

/**
 * As much of an `AnalyserNode` as the visualiser actually reads, and no more.
 *
 * The same structural trick `platform.ts` uses for `fetch`: this package
 * compiles without the DOM and cannot name `AnalyserNode`, but a real one
 * satisfies this by being itself. Naming two members rather than the whole node
 * also says plainly how small the dependency is — a native implementation that
 * ever wants a visualiser has two functions to provide, not a Web Audio graph.
 */
export interface FrequencyAnalyser {
  readonly frequencyBinCount: number
  getByteFrequencyData(into: Uint8Array): void
}

/**
 * What this engine can actually do.
 *
 * Read by the visualiser and the settings page: a control
 * for something the platform cannot do is not rendered, and settings says why,
 * the way the phone's About section does for crossfade today. Declaring them
 * beats feature-detection at each call site, which is how one platform ends up
 * silently missing a control nobody noticed it could have.
 *
 * Only what a screen consults is here. A flag nothing reads is not a
 * capability but a comment, and belongs in the engine that has it.
 */
export interface EngineCapabilities {
  /** Overlap two songs. The browser can; track-player cannot. */
  readonly crossfade: boolean
  /** Drive a live visualiser — `analyser()` returns null without this. */
  readonly analyser: boolean
}

/**
 * What the lock screen, the car and the notification shade show.
 *
 * The port hands the engine a song id and a URL, which is all a browser needs:
 * an `<audio>` element plays a URL and the page draws everything else. A phone
 * does not work that way. The operating system draws the now-playing card
 * itself, from metadata given to the player alongside the URL, and an engine
 * that only knows an id would put a blank card on the lock screen.
 *
 * So the queue's owner supplies this the same way it supplies `streamUrl`.
 * Everything is optional except the title, because everything else genuinely
 * can be missing — a song with no album art is common and a card without it is
 * fine, whereas a card with no title is a bug.
 */
export interface TrackMetadata {
  readonly title: string
  readonly artist?: string
  readonly album?: string
  /** Absolute URL. Omitted where there is none, or none the player may fetch. */
  readonly artwork?: string
  readonly duration?: number
  /** MIME type, where the platform wants a hint. */
  readonly contentType?: string
}

/**
 * How `load` puts a song on.
 *
 * Loading the song an engine already has carries on with it, on every engine:
 * nothing is fetched again, the position stays where it is unless `startAt`
 * moves it, and `autoplay` still plays it. That is what makes the join after a
 * gapless or crossfaded handover seamless — the provider loads the song the
 * engine moved to, and it is left playing — and why asking again for the song
 * on screen does not send it back to 0:00. An engine forgets its song when it
 * fails or cannot play it, so asking again after that loads it afresh.
 */
export interface LoadOptions {
  /** Default true. False loads a song ready to play without starting it. */
  readonly autoplay?: boolean
  /** Seconds in to begin, for resuming where you left off. */
  readonly startAt?: number
}

/**
 * What an engine needs from whoever owns the queue.
 *
 * Handed over through `PlaybackEngine.connect` and held privately by each
 * engine: the port has no assignable members for these, so there is one way
 * to wire an engine and one place to read how.
 */
export interface EngineWiring {
  /** Called when a song finishes on its own, so the queue can advance. */
  onTrackEnd: (() => void) | null
  /** What to preload, for gapless and crossfade. Null means nothing follows. */
  nextTrackId: (() => number | null) | null
  /** Where to fetch a song. Null falls back to the engine's own default. */
  streamUrl: ((songId: number) => string) | null
  /**
   * The headers a song's request has to carry, or null when it needs none.
   *
   * For the one address that is no use bare: a bucket song, behind a doorman
   * that reads a bearer header and nothing else. Only an engine that can send
   * headers reads this — a phone's player takes them with each track. A
   * browser's `<audio>` element cannot, which is why its bucket addresses are
   * the app's own and a service worker signs for them; that engine never asks.
   */
  streamHeaders: ((songId: number) => Readonly<Record<string, string>> | null) | null
  /**
   * What to show for a song where the platform draws the now-playing card.
   * Null, or a null answer, means the engine shows what it can work out.
   */
  trackMetadata: ((songId: number) => TrackMetadata | null) | null
  /**
   * Loudness of a song in integrated LUFS, or null when not analysed yet.
   * Read by both engines when matching volume.
   */
  trackLoudness: ((songId: number) => number | null) | null
  /** Every progress tick, for counting a play. */
  onProgress: ((currentTime: number, duration: number) => void) | null
}

/** Settings the engine applies to playback on this device. */
export interface EngineConfig {
  readonly crossfadeSeconds?: number
  readonly matchVolume?: boolean
}

export interface PlaybackEngine {
  readonly capabilities: EngineCapabilities

  readonly state: EngineState
  readonly currentSongId: number | null
  /**
   * The playhead, read directly rather than from `state`.
   *
   * `state.currentTime` updates on a timer, which is often enough to draw a
   * progress bar and not nearly enough for a drawing that moves on the beat,
   * or to tell whether Previous should restart the song. This asks the engine
   * where it is right now.
   */
  readonly playhead: number

  subscribe(listener: (state: EngineState) => void): () => void

  configure(options: EngineConfig): void

  load(songId: number, options?: LoadOptions): Promise<void>
  play(): Promise<void>
  pause(): void
  seek(seconds: number): void

  setVolume(volume: number): void
  setMuted(muted: boolean): void

  /** Null where `capabilities.analyser` is false. */
  analyser(): FrequencyAnalyser | null

  destroy(): void

  /**
   * Point the engine at whoever owns the queue.
   *
   * A method rather than six assignable properties, and not only for tidiness:
   * a provider that assigns to an engine it created during render is mutating
   * render-owned state, which the React Compiler stops — rightly, since the
   * thing being mutated looks to it like a value React manages. Handing the
   * wiring over in one call says what is really happening: the engine outlives
   * every render and is being told where to ask.
   *
   * Returns the undo, so an effect can clean up after itself. Fields left out
   * are unchanged; passing null for one clears it.
   */
  connect(wiring: Partial<EngineWiring>): () => void

  /**
   * Tell an engine that draws the operating system's now-playing card itself
   * that what the card shows of this song may have changed: a cover kept
   * since, a title edited. Only the phone's has one; a browser's card is the
   * media session's, and that engine leaves this out.
   */
  refreshNowPlaying?(songId: number): void

  /**
   * Tell an engine that keeps a lookahead that the order behind the current
   * song changed, or where the next song comes from: the phone's lends the
   * player the next song, and the browser's fetches it ahead of a handover.
   */
  refreshLookahead?(): void
}
