import { answerLive } from './live.js'
import { start } from './videoIds.js'

/**
 * The entry point of the script the manifest puts into the YouTube sites' own
 * world, for the two things only that world can read: whether the video is
 * live (live.ts), on all three, and each Up next row's video (videoIds.ts), on
 * YouTube Music, the one with a queue. Apart from both so the content script
 * can share their names without starting them too: in the content script's
 * world the page's data cannot be seen, and a second stamper there would wipe
 * what this one writes.
 */
answerLive(document)
if (location.hostname === 'music.youtube.com') start()
