import { describe, expect, it } from 'vitest'
import { base64ToBytes, bytesToBase64, bytesToHex } from './base64.js'

describe('base64 and hex', () => {
  it('round-trips every byte value and every padding remainder', () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i)
    expect([...base64ToBytes(bytesToBase64(all))]).toEqual([...all])

    for (let length = 0; length <= 32; length++) {
      const slice = all.subarray(0, length)
      const encoded = bytesToBase64(slice)
      expect(encoded).toBe(Buffer.from(slice).toString('base64'))
      const decoded = base64ToBytes(encoded)
      expect([...decoded]).toEqual([...slice])
      expect(decoded.buffer.byteLength).toBe(length)
    }
  })

  it('decodes URL-safe base64 and ignores whitespace', () => {
    const bytes = [251, 255, 191, 0, 62]
    const standard = Buffer.from(bytes).toString('base64')
    const urlSafe = standard.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    expect([...base64ToBytes(urlSafe)]).toEqual(bytes)
    expect([...base64ToBytes(`  ${standard.slice(0, 4)}\n${standard.slice(4)} `)]).toEqual(bytes)
  })

  it('formats lowercase hex', () => {
    expect(bytesToHex(new Uint8Array([]))).toBe('')
    expect(bytesToHex(new Uint8Array([0, 15, 16, 255]))).toBe('000f10ff')
  })
})
