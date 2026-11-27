import { base64ToBytes, type Motion } from '@selfmp3/shared'

/**
 * A song's motion curve, ready to be read sixty times a second.
 *
 * The server sends it as base64 (schemas/motion.ts); a visual wants plain
 * bytes it can index without allocating, so it is decoded once, when it
 * arrives, and sampled against the playhead every frame after that.
 */
export interface MotionCurve {
  /** Frames per second. */
  readonly rate: number
  /** Seconds covered. */
  readonly duration: number
  /** One byte per frame, 0–255: quiet to loud. */
  readonly loudness: Uint8Array
  /** One byte per frame, 0–255: how hard something just hit. */
  readonly onset: Uint8Array
}

export function decodeMotion(motion: Motion): MotionCurve {
  return {
    rate: motion.rate,
    duration: motion.duration,
    loudness: base64ToBytes(motion.loudness),
    onset: base64ToBytes(motion.onset),
  }
}

const SILENT = { level: 0, onset: 0 } as const

/**
 * Level 0–1 and onset 0–1 at a time, linearly interpolated between frames;
 * 0 past the end, and for a curve with nothing in it. A time before the start
 * reads the first frame.
 */
export function sampleMotion(
  curve: MotionCurve,
  seconds: number,
): { level: number; onset: number } {
  const frames = Math.min(curve.loudness.length, curve.onset.length)
  if (frames === 0 || !(curve.rate > 0) || !Number.isFinite(seconds)) return { ...SILENT }
  const position = Math.max(0, seconds) * curve.rate
  const index = Math.floor(position)
  if (index >= frames) return { ...SILENT }

  const next = Math.min(index + 1, frames - 1)
  const t = position - index
  const at = (bytes: Uint8Array): number => {
    const a = bytes[index] ?? 0
    const b = bytes[next] ?? 0
    return (a + (b - a) * t) / 255
  }
  return { level: at(curve.loudness), onset: at(curve.onset) }
}
