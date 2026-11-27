import { endianness } from 'node:os'

const LITTLE_ENDIAN = endianness() === 'LE'

/**
 * Copy 32-bit little-endian float PCM samples out of `raw` into a fresh `Float32Array`
 * with its own backing `ArrayBuffer`.
 */
export function pcmFloats(raw: Buffer, samples?: number): Float32Array {
  const whole = Math.floor(raw.length / 4)
  const count = samples === undefined ? whole : Math.max(0, Math.min(whole, samples))
  if (count === 0) return new Float32Array(0)
  if (LITTLE_ENDIAN) {
    if (raw.byteOffset % 4 === 0) {
      return new Float32Array(raw.buffer, raw.byteOffset, count).slice()
    }
    const copy = new Uint8Array(count * 4)
    copy.set(raw.subarray(0, count * 4))
    return new Float32Array(copy.buffer)
  }
  const out = new Float32Array(count)
  for (let i = 0; i < count; i++) out[i] = raw.readFloatLE(i * 4)
  return out
}
