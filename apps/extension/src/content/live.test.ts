// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { answerLive, isLive } from './live.js'

/**
 * The player's answer is a method the page's own script puts on
 * `#movie_player`; here it is set by hand, in the shape the live page had on
 * 2026-11-22 (ABC News Live: `isLive: true`; an ended stream: `isLiveContent`
 * only).
 */
function player(videoDetails: object | null): void {
  document.body.replaceChildren()
  const element = document.createElement('div')
  element.id = 'movie_player'
  Object.assign(element, { getPlayerResponse: () => (videoDetails ? { videoDetails } : null) })
  document.body.append(element)
}

describe('whether the video is live, asked of the page’s world', () => {
  beforeAll(() => answerLive(document))
  beforeEach(() => document.documentElement.removeAttribute('data-selfmp3-live'))

  it('is live while the player says so, and while it is still to start', () => {
    player({ videoId: 'KQhNZQ_Uag8', isLive: true, isLiveContent: true })
    expect(isLive(document, 'KQhNZQ_Uag8')).toBe(true)
    player({ videoId: 'upcomingVid', isUpcoming: true })
    expect(isLive(document, 'upcomingVid')).toBe(true)
  })

  it('is not live once the stream has ended, nor for a song', () => {
    player({ videoId: 'jfKfPfyJRdk', isLiveContent: true })
    expect(isLive(document, 'jfKfPfyJRdk')).toBe(false)
    player({ videoId: 'dQw4w9WgXcQ' })
    expect(isLive(document, 'dQw4w9WgXcQ')).toBe(false)
  })

  it('does not take the last video’s answer for this one', () => {
    player({ videoId: 'KQhNZQ_Uag8', isLive: true })
    expect(isLive(document, 'dQw4w9WgXcQ')).toBe(false)
  })

  it('is not live with no player yet, or one with nothing loaded', () => {
    document.body.replaceChildren()
    expect(isLive(document, 'KQhNZQ_Uag8')).toBe(false)
    player(null)
    expect(isLive(document, 'KQhNZQ_Uag8')).toBe(false)
  })
})
