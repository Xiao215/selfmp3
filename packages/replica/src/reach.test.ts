import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUCKET_CAP_CODE, DOORMAN_ERROR, DoormanError } from '@selfmp3/shared'
import {
  doormanTrouble,
  forgetDoormanTrouble,
  noteDoormanAnswer,
  noteDoormanUnreachable,
  onDoormanTrouble,
} from './reach.js'

afterEach(() => {
  forgetDoormanTrouble()
})

describe('doorman reachability trouble tracking', () => {
  it('marks unreachable on status 0 and clears on any subsequent answer', () => {
    const seen: unknown[] = []
    const off = onDoormanTrouble(t => seen.push(t))

    noteDoormanAnswer({
      bucket: false,
      write: false,
      error: new DoormanError(0, DOORMAN_ERROR.unreachable, 'offline'),
    })
    expect(doormanTrouble()).toEqual({ kind: 'unreachable', message: 'offline', bucket: false })

    // Duplicate identical trouble does not re-notify listeners.
    noteDoormanAnswer({
      bucket: false,
      write: false,
      error: new DoormanError(0, DOORMAN_ERROR.unreachable, 'offline'),
    })
    expect(seen).toHaveLength(1)

    // Any answer clears doorman-level trouble.
    noteDoormanAnswer({ bucket: false, write: false, answer: true })
    expect(doormanTrouble()).toBeNull()
    expect(seen).toHaveLength(2)
    off()
  })

  it('requires a bucket answer to clear bucket-level failure, and a write answer to clear capped', () => {
    noteDoormanAnswer({
      bucket: true,
      write: false,
      error: new DoormanError(502, DOORMAN_ERROR.bucketUnreachable, 'b2 down'),
    })
    expect(doormanTrouble()).toEqual({ kind: 'failing', message: 'b2 down', bucket: true })

    // Non-bucket doorman answer does not clear bucket trouble.
    noteDoormanAnswer({ bucket: false, write: false, answer: true })
    expect(doormanTrouble()?.kind).toBe('failing')

    // Bucket answer clears it.
    noteDoormanAnswer({ bucket: true, write: false, answer: true })
    expect(doormanTrouble()).toBeNull()

    // Bucket cap on read is ignored (handled by hold.ts); cap on write sets capped.
    noteDoormanAnswer({
      bucket: true,
      write: false,
      error: new DoormanError(403, BUCKET_CAP_CODE, 'cap hit'),
    })
    expect(doormanTrouble()).toBeNull()

    noteDoormanAnswer({
      bucket: true,
      write: true,
      error: new DoormanError(403, BUCKET_CAP_CODE, 'cap hit'),
    })
    expect(doormanTrouble()).toEqual({ kind: 'capped', message: 'cap hit', bucket: true })

    // A bucket read does not clear capped; only a bucket write does.
    noteDoormanAnswer({ bucket: true, write: false, answer: true })
    expect(doormanTrouble()?.kind).toBe('capped')
    noteDoormanAnswer({ bucket: true, write: true, answer: true })
    expect(doormanTrouble()).toBeNull()
  })

  it('ignores non-DoormanErrors and 4xx client errors, and supports manual unreachable/forget', () => {
    noteDoormanAnswer({ bucket: false, write: false, error: new Error('boom') })
    noteDoormanAnswer({
      bucket: false,
      write: false,
      error: new DoormanError(401, DOORMAN_ERROR.signedOut, 'signed out'),
    })
    expect(doormanTrouble()).toBeNull()

    const listener = vi.fn()
    const off = onDoormanTrouble(listener)
    noteDoormanUnreachable()
    expect(doormanTrouble()).toEqual({
      kind: 'unreachable',
      message: 'Your storage can’t be reached',
      bucket: false,
    })
    forgetDoormanTrouble()
    expect(doormanTrouble()).toBeNull()
    expect(listener).toHaveBeenCalledTimes(2)
    off()
  })
})
