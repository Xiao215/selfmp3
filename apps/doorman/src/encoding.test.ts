import { describe, expect, it } from 'vitest'
import {
  TOKEN_PATTERN,
  fromBase64,
  fromBase64Url,
  fromUtf8,
  randomToken,
  sameSecret,
  secureHex,
  sha256Base64,
  sha256Hex,
  toBase64,
  toBase64Url,
  utf8,
} from './encoding.js'

describe('encoding helpers', () => {
  it('round-trips UTF-8, base64, and base64url', () => {
    const text = 'hello 音楽 🎵'
    const bytes = utf8(text)
    expect(fromUtf8(bytes)).toBe(text)

    const b64 = toBase64(bytes)
    expect(fromBase64(b64)).toEqual(bytes)
    expect(fromBase64('!!!not-base64!!!')).toBeNull()

    // Bytes that produce +, /, and = in standard base64 use -, _ and no padding in base64url.
    const tricky = new Uint8Array([0xfb, 0xff, 0xfe, 0x01])
    const b64u = toBase64Url(tricky)
    expect(b64u).not.toMatch(/[+/=]/)
    expect(fromBase64Url(b64u)).toEqual(tricky)
  })

  it('rejects non-canonical base64url spellings with non-zero trailing bits', () => {
    // 1 byte (0x00) encodes canonically as "AA"; "AB" has a non-zero spare bit and must be rejected.
    expect(toBase64Url(new Uint8Array([0]))).toBe('AA')
    expect(fromBase64Url('AA')).toEqual(new Uint8Array([0]))
    expect(fromBase64Url('AB')).toBeNull()
    expect(fromBase64Url('A+')).toBeNull()
    expect(fromBase64Url('A=')).toBeNull()
  })

  it('generates well-formed tokens and hex ids, and hashes consistently', async () => {
    const token = randomToken()
    expect(TOKEN_PATTERN.test(token)).toBe(true)
    expect(fromBase64Url(token)?.byteLength).toBe(32)

    const hex = secureHex(16)
    expect(hex).toMatch(/^[0-9a-f]{32}$/)

    expect(await sha256Hex('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
    expect(await sha256Base64('abc')).toBe('ungWv48Bz+pBQUDeXa4iI7ADYaOWF3qctBD/YfIAFa0=')
  })

  it('compares secrets accurately regardless of length or prefix overlap', async () => {
    expect(await sameSecret('secret-value', 'secret-value')).toBe(true)
    expect(await sameSecret('secret-value', 'secret-valuE')).toBe(false)
    expect(await sameSecret('short', 'short-longer')).toBe(false)
    expect(await sameSecret('', '')).toBe(true)
  })
})
