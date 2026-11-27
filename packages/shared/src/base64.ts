/**
 * Bytes to and from base64 and hex, in plain JavaScript.
 *
 * Shared runs in browsers, Node, Cloudflare Workers and React Native, where
 * `Buffer` is not everywhere and `atob`/`btoa` are DOM globals that fail on
 * URL-safe alphabets or large slices. Keeping one table-driven implementation
 * here lets every package drop its own copy.
 */

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Each ASCII byte's six bits, or -1; `-` and `_` read as their URL-safe selves too. */
const BASE64_SEXTETS: Int8Array = (() => {
  const table = new Int8Array(128).fill(-1)
  for (let i = 0; i < BASE64_ALPHABET.length; i++) table[BASE64_ALPHABET.charCodeAt(i)] = i
  table['-'.charCodeAt(0)] = 62
  table['_'.charCodeAt(0)] = 63
  return table
})()

const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, byte) =>
  byte.toString(16).padStart(2, '0'),
)

/** Standard padded base64 (`+`, `/`, `=`) from arbitrary bytes. */
export function bytesToBase64(bytes: Uint8Array): string {
  const fullEnd = bytes.length - (bytes.length % 3)
  const parts: string[] = []
  let chunk = ''
  for (let i = 0; i < fullEnd; i += 3) {
    const triple = ((bytes[i] ?? 0) << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0)
    chunk +=
      (BASE64_ALPHABET[(triple >> 18) & 63] ?? '') +
      (BASE64_ALPHABET[(triple >> 12) & 63] ?? '') +
      (BASE64_ALPHABET[(triple >> 6) & 63] ?? '') +
      (BASE64_ALPHABET[triple & 63] ?? '')
    if (chunk.length >= 32_768) {
      parts.push(chunk)
      chunk = ''
    }
  }
  const rest = bytes.length - fullEnd
  if (rest === 1) {
    const a = bytes[fullEnd] ?? 0
    chunk += `${BASE64_ALPHABET[(a >> 2) & 63] ?? ''}${BASE64_ALPHABET[(a << 4) & 63] ?? ''}==`
  } else if (rest === 2) {
    const pair = ((bytes[fullEnd] ?? 0) << 8) | (bytes[fullEnd + 1] ?? 0)
    chunk +=
      `${BASE64_ALPHABET[(pair >> 10) & 63] ?? ''}` +
      `${BASE64_ALPHABET[(pair >> 4) & 63] ?? ''}` +
      `${BASE64_ALPHABET[(pair << 2) & 63] ?? ''}=`
  }
  if (chunk) parts.push(chunk)
  return parts.join('')
}

/**
 * Base64 (standard or URL-safe) to bytes, backed by an exact-length `ArrayBuffer`.
 * Padding, whitespace and anything else outside the alphabet are skipped.
 */
export function base64ToBytes(text: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(Math.floor((text.length * 3) / 4))
  let length = 0
  let buffer = 0
  let bits = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    const value = code < 128 ? (BASE64_SEXTETS[code] ?? -1) : -1
    if (value < 0) continue
    buffer = ((buffer << 6) | value) & 0xffffff
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out[length++] = (buffer >> bits) & 0xff
    }
  }
  return out.slice(0, length)
}

/** Bytes as lowercase hexadecimal. */
export function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i++) out += HEX_TABLE[bytes[i] ?? 0] ?? '00'
  return out
}
