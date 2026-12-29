import type { ReactNode, Ref } from 'react'
import type { ScrollViewProps } from 'react-native'
import { act, fireEvent, render, screen } from '@testing-library/react-native'
import type { ParsedLyrics } from '@selfmp3/shared'

import { MANUAL_SCROLL_MS } from './nowPlaying.model'
import { StageLyrics } from './StageLyrics'

/**
 * Synced lyrics follow the song, hold off for `MANUAL_SCROLL_MS` after a hand
 * scroll, and glide back once the hand has been still that long while playing.
 */

const mockScrollTo = jest.fn()
const mockSeekTo = jest.fn()
const mockWheelListeners = new Map<string, Set<() => void>>()

function emitScrollInput(type: 'wheel' | 'touchmove'): void {
  for (const listener of mockWheelListeners.get(type) ?? []) listener()
}

jest.mock('../../ui/components/Scroll', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native')
  const ScrollView = React.forwardRef(function MockScrollView(
    props: ScrollViewProps,
    ref: Ref<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({
      scrollTo: mockScrollTo,
      getScrollableNode: () => ({
        addEventListener: (type: string, listener: () => void) => {
          const set = mockWheelListeners.get(type) ?? new Set()
          set.add(listener)
          mockWheelListeners.set(type, set)
        },
        removeEventListener: (type: string, listener: () => void) => {
          mockWheelListeners.get(type)?.delete(listener)
        },
      }),
    }))
    return <RNView testID="lyrics-scroll" {...props} />
  })
  return { ScrollView }
})

let mockState = { position: 1, playing: true }
const mockListeners = new Set<() => void>()
function setPlayer(next: Partial<typeof mockState>): void {
  mockState = { ...mockState, ...next }
  for (const listener of mockListeners) listener()
}
function mockSubscribe(listener: () => void): () => void {
  mockListeners.add(listener)
  return () => mockListeners.delete(listener)
}

jest.mock('../../player/PlayerProvider', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react')
  return {
    usePlayerProgress: () => ({
      position: useSyncExternalStore(mockSubscribe, () => mockState.position),
      duration: 120,
      buffered: 120,
    }),
    usePlayerPlaying: () => useSyncExternalStore(mockSubscribe, () => mockState.playing),
    usePlayerCommands: () => ({ seekTo: mockSeekTo }),
  }
})

// Each line's y position is fixed so measureLayout answers without a simulator.
jest.mock('../../ui/components/Press', () => {
  const React = jest.requireActual<typeof import('react')>('react')
  const { Pressable } = jest.requireActual<typeof import('react-native')>('react-native')
  const Press = React.forwardRef(function MockPress(
    props: { accessibilityLabel?: string; onPress?: () => void; children?: ReactNode },
    ref: Ref<unknown>,
  ) {
    React.useImperativeHandle(ref, () => ({
      measureLayout: (
        _relativeTo: unknown,
        onSuccess: (x: number, y: number, w: number, h: number) => void,
      ) => {
        const idx = Number(props.accessibilityLabel?.replace(/\D/g, '') ?? 0)
        onSuccess(0, idx * 40, 300, 30)
      },
    }))
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.accessibilityLabel}
        onPress={props.onPress}
      >
        {props.children}
      </Pressable>
    )
  })
  return { Press }
})

const PARSED: ParsedLyrics = {
  synced: true,
  lines: [
    { time: 1, text: 'Line 1' },
    { time: 5, text: 'Line 2' },
    { time: 9, text: 'Line 3' },
  ],
}

async function mountLyrics(still = false) {
  const rendered = await render(
    <StageLyrics parsed={PARSED} roman={null} focus={false} fontSize={24} still={still} />,
  )
  await fireEvent(screen.getByTestId('lyrics-scroll'), 'layout', {
    nativeEvent: { layout: { width: 400, height: 600 } },
  })
  return rendered
}

describe('StageLyrics manual scroll hold-off', () => {
  beforeEach(() => {
    jest.useFakeTimers()
    jest.setSystemTime(10_000)
    mockScrollTo.mockClear()
    mockSeekTo.mockClear()
    mockWheelListeners.clear()
    mockState = { position: 1, playing: true }
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  it('holds off for 2.5 s after a wheel scroll and glides back when stillness runs out', async () => {
    await mountLyrics()
    expect(mockScrollTo).toHaveBeenCalledTimes(1)
    mockScrollTo.mockClear()

    await act(async () => emitScrollInput('wheel'))

    // Moving to the next line within 2.5 s does not fight the reader.
    await act(async () => {
      jest.advanceTimersByTime(1_000)
      setPlayer({ position: 5 })
    })
    expect(mockScrollTo).not.toHaveBeenCalled()

    // Still under 2.5 s: still held off.
    await act(async () => {
      jest.advanceTimersByTime(1_400)
    })
    expect(mockScrollTo).not.toHaveBeenCalled()

    // At 2.5 s of stillness, glides back to the active line even without another line change.
    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    expect(MANUAL_SCROLL_MS).toBe(2_500)
    expect(mockScrollTo).toHaveBeenCalledTimes(1)
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 95, animated: true })
  })

  it('resets the 2.5 s wait when the reader scrolls again', async () => {
    await mountLyrics()
    mockScrollTo.mockClear()

    await act(async () => emitScrollInput('wheel'))
    await act(async () => {
      jest.advanceTimersByTime(2_000)
      emitScrollInput('wheel')
    })
    await act(async () => {
      jest.advanceTimersByTime(2_400)
    })
    expect(mockScrollTo).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    expect(mockScrollTo).toHaveBeenCalledTimes(1)
  })

  it('waits until a phone drag finishes before counting the 2.5 s hold-off', async () => {
    await mountLyrics()
    mockScrollTo.mockClear()

    const scroller = screen.getByTestId('lyrics-scroll')
    await fireEvent(scroller, 'scrollBeginDrag')

    // Holding a finger down longer than 2.5 s never snaps away.
    await act(async () => {
      jest.advanceTimersByTime(4_000)
      setPlayer({ position: 5 })
    })
    expect(mockScrollTo).not.toHaveBeenCalled()

    // Lifting the finger starts the 2.5 s countdown.
    await fireEvent(scroller, 'scrollEndDrag')
    await act(async () => {
      jest.advanceTimersByTime(2_400)
    })
    expect(mockScrollTo).not.toHaveBeenCalled()

    await act(async () => {
      jest.advanceTimersByTime(100)
    })
    expect(mockScrollTo).toHaveBeenCalledTimes(1)
    expect(mockScrollTo).toHaveBeenCalledWith({ y: 95, animated: true })
  })

  it('does not snap back while paused, and resumes once playback starts again', async () => {
    mockState = { position: 1, playing: false }
    await mountLyrics()
    mockScrollTo.mockClear()

    await act(async () => emitScrollInput('wheel'))
    await act(async () => {
      jest.advanceTimersByTime(5_000)
    })
    expect(mockScrollTo).not.toHaveBeenCalled()

    await act(async () => {
      setPlayer({ playing: true })
    })
    await act(async () => {
      jest.advanceTimersByTime(0)
    })
    expect(mockScrollTo).toHaveBeenCalledTimes(1)
  })

  it('clears the hold-off immediately when tapping a line to seek', async () => {
    await mountLyrics()
    mockScrollTo.mockClear()

    await act(async () => emitScrollInput('wheel'))
    await fireEvent.press(screen.getByRole('button', { name: 'Line 2' }))
    expect(mockSeekTo).toHaveBeenCalledWith(5)

    await act(async () => {
      setPlayer({ position: 5 })
    })
    expect(mockScrollTo).toHaveBeenCalledTimes(1)
  })
})
