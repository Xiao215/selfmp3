// Unistyles has no native side in a test: its own mocks stand in, and the app's
// themes are configured the way the entry file configures them.
require('react-native-unistyles/mocks')
require('./src/ui/theme/unistyles')

// What a component test needs that a simulator would otherwise provide.
//
// Only the native modules a primitive reaches on its way to the screen. This
// is not a place to stub the app's own code: a test that renders a component
// against fakes of its own dependencies proves the fakes work.

// The player's native side, which the engine port speaks to. The web build
// never reaches it: every importer has a web twin or is the phone's alone.
jest.mock('react-native-track-player', () => ({
  __esModule: true,
  default: { registerPlaybackService: jest.fn(), addEventListener: jest.fn() },
  Event: {},
  State: {},
}))

// The preview player a review listens through on a phone (ports/listen.ts).
// A test renders the review with the listening hook faked; this only keeps
// the module from reaching for a native side it does not have.
jest.mock('expo-audio', () => ({
  setAudioModeAsync: () => Promise.resolve(),
  preload: () => Promise.resolve(),
  clearPreloadedSource: () => Promise.resolve(),
  createAudioPlayer: () => ({
    currentStatus: { playbackState: 'unknown' },
    addListener: () => ({ remove() {} }),
    play() {},
    pause() {},
    replace() {},
    seekTo: () => Promise.resolve(),
    remove() {},
  }),
}))

// Files, which no component touches directly but providers pull in.
jest.mock('expo-file-system', () => ({
  File: class {
    exists = false
    textSync() {
      return ''
    }
    write() {}
  },
  Directory: class {
    exists = false
    create() {}
  },
  Paths: { document: '/tmp', cache: '/tmp' },
}))

// The app's own loopback server for a bucket song (modules/song-stream), which
// ports/songStream.ts requires: providers reach the played-songs folder on
// their way to the player. It never listens here, so a song has no address.
jest.mock('expo', () => {
  const actual = jest.requireActual('expo')
  const songStream = {
    address: () => null,
    fetch: () => Promise.resolve(null),
    cancel() {},
    stopAll() {},
    addListener: () => ({ remove() {} }),
  }
  return {
    ...actual,
    requireNativeModule: name =>
      name === 'SongStream' ? songStream : actual.requireNativeModule(name),
  }
})

// Worklets in a test run in-process, with no UI thread to wait for: a worklet
// run there at once (`ports/uiThread.ts`) just runs. Its JavaScript half throws
// for `runOnUISync`, as a browser has no UI thread either.
jest.mock('react-native-worklets', () => ({
  ...jest.requireActual('react-native-worklets'),
  runOnUISync: (work, ...args) => work(...args),
}))

// TanStack Query's default five-minute garbage-collection timer on queries and
// mutations keeps Jest workers open after a component unmounts unless disabled.
jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query')
  class TestQueryClient extends actual.QueryClient {
    constructor(config = {}) {
      super({
        ...config,
        defaultOptions: {
          ...config.defaultOptions,
          queries: {
            gcTime: Infinity,
            ...config.defaultOptions?.queries,
          },
          mutations: {
            gcTime: Infinity,
            ...config.defaultOptions?.mutations,
          },
        },
      })
    }
  }
  return {
    ...actual,
    QueryClient: TestQueryClient,
  }
})
