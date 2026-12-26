import { describe, expect, it } from 'vitest'
import { ListenService } from './listen.js'

const TRACK = 'https://music.youtube.com/watch?v=m9SMT5ipbxk'

/** yt-dlp that hands out numbered links expiring at `expire` (seconds), counting its runs. */
function fakeYtDlp(expire: number | null) {
  let runs = 0
  return {
    get runs() {
      return runs
    },
    findAudio: () => {
      runs++
      const query = expire === null ? '' : `&expire=${expire}`
      return Promise.resolve({
        url: `https://rr1.googlevideo.test/videoplayback?n=${runs}${query}`,
        ext: 'm4a',
        year: 2024,
      })
    },
  }
}

describe('ListenService', () => {
  it('keeps what a listen found for the import, and never looks anything up for it', async () => {
    let now = 1_000_000
    const ytdlp = fakeYtDlp(4_000)
    const listen = new ListenService(ytdlp, () => now)

    expect(listen.known(TRACK)).toBeNull()
    expect(ytdlp.runs).toBe(0)

    const found = await listen.source(TRACK)
    expect(listen.known(TRACK)).toBe(found)

    // Past the margin before it expires, it is not offered.
    now = 4_000_000 - 9 * 60_000
    expect(listen.known(TRACK)).toBeNull()
    expect(ytdlp.runs).toBe(1)
  })

  it('asks yt-dlp once for a track, however often the player seeks', async () => {
    const ytdlp = fakeYtDlp(4_000)
    const listen = new ListenService(ytdlp, () => 1_000_000)

    const first = await listen.source(TRACK)
    expect(await listen.source(TRACK)).toBe(first)
    expect(ytdlp.runs).toBe(1)
  })

  it('shares one run between requests that arrive together', async () => {
    const ytdlp = fakeYtDlp(4_000)
    const listen = new ListenService(ytdlp, () => 1_000_000)

    const [a, b] = await Promise.all([listen.source(TRACK), listen.source(TRACK)])
    expect(a).toBe(b)
    expect(ytdlp.runs).toBe(1)
  })

  it('looks the link up again before YouTube lets it expire', async () => {
    let now = 1_000_000
    const ytdlp = fakeYtDlp(4_000) // 4,000,000 ms
    const listen = new ListenService(ytdlp, () => now)

    await listen.source(TRACK)
    now = 4_000_000 - 11 * 60_000
    await listen.source(TRACK)
    expect(ytdlp.runs).toBe(1)

    now = 4_000_000 - 9 * 60_000
    await listen.source(TRACK)
    expect(ytdlp.runs).toBe(2)
  })

  it('keeps a link with no expiry for an hour', async () => {
    let now = 0
    const ytdlp = fakeYtDlp(null)
    const listen = new ListenService(ytdlp, () => now)

    await listen.source(TRACK)
    now = 59 * 60_000
    await listen.source(TRACK)
    now = 61 * 60_000
    await listen.source(TRACK)
    expect(ytdlp.runs).toBe(2)
  })

  it('reads bilibili’s deadline parameter as expiry too', async () => {
    let now = 1_000_000
    let runs = 0
    const listen = new ListenService(
      {
        findAudio: () => {
          runs++
          return Promise.resolve({
            url: `https://upos.bilivideo.test/a.m4s?deadline=4000&n=${runs}`,
            ext: 'm4a',
            year: null,
          })
        },
      },
      () => now,
    )
    await listen.source('https://www.bilibili.com/video/BV13x41117TL')
    now = 4_000_000 - 11 * 60_000
    await listen.source('https://www.bilibili.com/video/BV13x41117TL')
    expect(runs).toBe(1)
    now = 4_000_000 - 9 * 60_000
    await listen.source('https://www.bilibili.com/video/BV13x41117TL')
    expect(runs).toBe(2)
  })

  it('looks up afresh once a link is forgotten', async () => {
    const ytdlp = fakeYtDlp(4_000)
    const listen = new ListenService(ytdlp, () => 1_000_000)

    const first = await listen.source(TRACK)
    listen.forget(TRACK)
    expect(await listen.source(TRACK)).not.toBe(first)
  })

  it('does not keep a failure', async () => {
    let fail = true
    const listen = new ListenService(
      {
        findAudio: () =>
          fail
            ? Promise.reject(new Error('Sign in to confirm you are not a bot'))
            : Promise.resolve({
                url: 'https://rr1.googlevideo.test/videoplayback?expire=9999999999',
                ext: 'm4a',
                year: null,
              }),
      },
      () => 0,
    )

    await expect(listen.source(TRACK)).rejects.toThrow(/not a bot/)
    fail = false
    await expect(listen.source(TRACK)).resolves.toMatchObject({
      url: expect.stringContaining('googlevideo'),
    })
  })
})
