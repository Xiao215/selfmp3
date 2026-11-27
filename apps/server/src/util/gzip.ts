import { gunzipSync } from 'node:zlib'

/**
 * Decompress `data` when it starts with gzip's two magic bytes, or return it
 * as-is when `fetch` or the caller has already decoded it.
 */
export function gunzipIfNeeded(data: Buffer): Buffer {
  return data.length > 1 && data[0] === 0x1f && data[1] === 0x8b ? gunzipSync(data) : data
}
