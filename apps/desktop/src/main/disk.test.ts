import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { answerFromDisk, fileStats } from './disk.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'selfmp3-disk-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('desktop disk file serving', () => {
  it('returns stats for files and null for directories or missing paths', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'track.m4a')
    fs.writeFileSync(file, '0123456789')

    expect((await fileStats(file))?.size).toBe(10)
    expect(await fileStats(dir)).toBeNull()
    expect(await fileStats(path.join(dir, 'missing.m4a'))).toBeNull()
  })

  it('answers full 200, partial 206 byte ranges, 416 out-of-range, and bodyless HEAD requests', async () => {
    const dir = tempDir()
    const file = path.join(dir, 'track.m4a')
    fs.writeFileSync(file, '0123456789')
    const stats = (await fileStats(file))!

    const full = answerFromDisk(new Request('app://selfmp3/track.m4a'), file, stats)
    expect(full.status).toBe(200)
    expect(await full.text()).toBe('0123456789')

    const partial = answerFromDisk(
      new Request('app://selfmp3/track.m4a', { headers: { Range: 'bytes=2-5' } }),
      file,
      stats,
    )
    expect(partial.status).toBe(206)
    expect(partial.headers.get('content-range')).toBe('bytes 2-5/10')
    expect(await partial.text()).toBe('2345')

    const badRange = answerFromDisk(
      new Request('app://selfmp3/track.m4a', { headers: { Range: 'bytes=50-60' } }),
      file,
      stats,
    )
    expect(badRange.status).toBe(416)
    expect(badRange.body).toBeNull()

    const head = answerFromDisk(
      new Request('app://selfmp3/track.m4a', { method: 'HEAD' }),
      file,
      stats,
    )
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()
  })
})
