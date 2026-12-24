/**
 * `@selfmp3/client` — what any client of this library does that is not drawing.
 *
 * The API client, the query hooks and the rules about which server answers,
 * compiled without the DOM so the same code runs in a browser, on a phone and
 * in a test. Everything platform-shaped is an interface in `platform.ts`.
 */
export type { ApiTransport, ClientRequestInit } from './platform.js'

export { ApiError, failureText, failureWords } from './api/error.js'
export { createApi, enqueuedBeforeFailing, type Api, type EnqueuedImport } from './api/api.js'
export { createMediaUrl, type MediaUrl } from './api/media.js'

export {
  normaliseBaseUrl,
  serverTransport,
  type ServerConnection,
} from './connection/connection.js'
// Which of a server's addresses answers, for a device that learned them from the bucket.
export * from './connection/reach.js'
// Two libraries' numbers for the same songs, lined up by the uid both know.
export * from './connection/serverIds.js'
// Importing without a screen: review, choices, the queue's words.
export * from './import/model.js'

export { configureClient, clientApi } from './runtime.js'

export { ClientStateProvider } from './queries/context.js'
export * from './queries/keys.js'
export * from './queries/queries.js'
export * from './queries/mutations.js'
export { STALE } from './queries/stale.js'
// A recomputed list kept as the same array while its items are the same.
export { useSameArray } from './queries/useSameArray.js'

export * from './downloads/downloadIndex.js'
export * from './downloads/syncPolicy.js'
// Songs kept because they were played: the budget, and the kept list as stored.
export * from './downloads/recentCopies.js'
// Progress at a pace a screen can draw, and background work a few at a time.
export * from './downloads/limited.js'
export * from './queue/playable.js'
export * from './queue/recovery.js'
// Auto-mix: the upcoming queue in a smooth order, and the fade for each handover.
export * from './queue/autoMix.js'
export * from './soundMap/soundMap.js'

/** Filtering and sorting a library, which every client does the same way. */
export * from './library/filter.js'
export * from './library/names.js'
export * from './library/recentTags.js'

/** Presence and handoff: pure rules, shared by every client. */
export * from './devices/handoff.js'
// A browser's name for itself, from its user agent.
export * from './devices/userAgent.js'
// The Devices list in Settings: folded, recent first, the rest behind a button.
export * from './devices/deviceList.js'
// Song ids across the devices wire, for a device that numbers songs its own way.
export * from './devices/translate.js'

export { createListenOutbox } from './listens/outbox.js'

/** Listening together: a room on the doorman, its clock, and its songs as tracks. */
export * from './room/roomApi.js'
export * from './room/roomClock.js'
export * from './room/roomTracks.js'
export * from './room/sharedApi.js'
export * from './room/shareApi.js'

/** The colours a cover lends Now Playing. */
export * from './art/palette.js'
/** The colour a cover lends what is playing: the row, the bars. */
export * from './art/coverColor.js'

export * from './theme/oklch.js'
export * from './theme/tokens.js'

export * from './listens/counting.js'

export type {
  EngineCapabilities,
  EngineConfig,
  EngineState,
  EngineWiring,
  FrequencyAnalyser,
  LoadOptions,
  PlaybackEngine,
  TrackMetadata,
} from './ports/engine.js'
// What both engines do the same way: state, listeners, wiring, the level and mute rule.
export * from './ports/engineCore.js'
export { parseServerEventData, type ServerEventStream } from './ports/events.js'
export { DownloadQueue, type DownloadQueueState } from './downloads/queue.js'
export type { DownloadStorage, DownloadTransfer, TransferProgress } from './ports/offline.js'
export {
  EMPTY_SELECTION,
  allSelected,
  clearSelection,
  clickSelected,
  enterSelection,
  pruneSelection,
  selectAllVisible,
  selectionActive,
  toggleSelected,
  type SelectionModifiers,
  type SelectionState,
} from './selection/selection.js'

export * from './songs/facts.js'

// A song's motion curve, decoded once and sampled against the playhead by the visuals.
export * from './motion/motion.js'
