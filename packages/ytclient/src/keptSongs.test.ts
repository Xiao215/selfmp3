import { describe, expect, it, vi } from 'vitest'
import { videoOf, withKeptSongs, type DeviceFile, type YouTubeCore } from './keptSongs.js'

function fakeFile(id: string): DeviceFile {
  return {
    bytes: new Uint8Array([1, 2, 3]),
    sha256: id.padEnd(64, '0'),
    meta: { title: id, artist: 'A', album: '', duration: 100, thumbnail: null, mime: 'audio/mp4' },
  }
}

function ytUrl(id: string): string {
  return `https://www.youtube.com/watch?v=${id}`
}

describe('videoOf', () => {
  it('extracts a YouTube video id and throws for non-video URLs', () => {
    expect(videoOf('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ')
    expect(() => videoOf('https://example.com/not-youtube')).toThrow('not a YouTube video')
  })
})

describe('withKeptSongs', () => {
  it('deduplicates concurrent downloads for the same video and fans out progress to all callers', async () => {
    let finish!: (file: DeviceFile) => void
    let emitProgress!: (p: number) => void
    const core: YouTubeCore = {
      describe: vi.fn(),
      download: vi.fn((_url, onProgress) => {
        emitProgress = onProgress
        return new Promise<DeviceFile>(resolve => {
          finish = resolve
        })
      }),
    }
    const dl = withKeptSongs(core)
    const url1 = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    const url2 = 'https://youtu.be/dQw4w9WgXcQ?t=10'

    const p1: number[] = []
    const p2: number[] = []
    const first = dl.download(url1, { onProgress: n => p1.push(n) })
    const second = dl.download(url2, { onProgress: n => p2.push(n) })

    expect(core.download).toHaveBeenCalledTimes(1)
    expect(dl.has(url1)).toBe(true)

    emitProgress(40)
    emitProgress(90)
    const file = fakeFile('dQw4w9WgXcQ')
    finish(file)

    expect(await first).toBe(file)
    expect(await second).toBe(file)
    expect(p1).toEqual([40, 90])
    expect(p2).toEqual([40, 90])
  })

  it('evicts failed downloads so a retry starts fresh, and settles cleanly', async () => {
    const core: YouTubeCore = {
      describe: vi.fn(),
      download: vi
        .fn()
        .mockRejectedValueOnce(new Error('network'))
        .mockResolvedValueOnce(fakeFile('abc12345678')),
    }
    const dl = withKeptSongs(core)
    const url = ytUrl('abc12345678')

    await expect(dl.download(url)).rejects.toThrow('network')
    await dl.settled(url)
    expect(dl.has(url)).toBe(false)

    const ok = await dl.download(url)
    expect(ok.meta.title).toBe('abc12345678')
    expect(core.download).toHaveBeenCalledTimes(2)
  })

  it('aborts only the waiting caller without stopping the underlying download', async () => {
    let finish!: (file: DeviceFile) => void
    const core: YouTubeCore = {
      describe: vi.fn(),
      download: vi.fn(
        () =>
          new Promise<DeviceFile>(resolve => {
            finish = resolve
          }),
      ),
    }
    const dl = withKeptSongs(core)
    const url = ytUrl('xyz98765432')
    const controller = new AbortController()

    const abortedWait = dl.download(url, { signal: controller.signal })
    const otherWait = dl.download(url)
    controller.abort(new Error('user cancelled'))

    await expect(abortedWait).rejects.toThrow('user cancelled')
    expect(dl.has(url)).toBe(true)

    const file = fakeFile('xyz98765432')
    finish(file)
    expect(await otherWait).toBe(file)
  })

  it('evicts the least-recently-used song once more than 8 are kept', async () => {
    const core: YouTubeCore = {
      describe: vi.fn(),
      download: vi.fn(async url => fakeFile(videoOf(url))),
    }
    const dl = withKeptSongs(core)
    const ids = Array.from({ length: 9 }, (_, i) => `vid0000000${i}`)

    for (const id of ids.slice(0, 8)) await dl.download(ytUrl(id))
    // Touch the oldest (vid00000000) so vid00000001 becomes LRU.
    await dl.download(ytUrl(ids[0]!))
    await dl.download(ytUrl(ids[8]!))

    expect(dl.has(ytUrl(ids[0]!))).toBe(true)
    expect(dl.has(ytUrl(ids[1]!))).toBe(false)
    expect(dl.has(ytUrl(ids[8]!))).toBe(true)
  })
})
