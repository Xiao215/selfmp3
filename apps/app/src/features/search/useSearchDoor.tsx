import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { StyleSheet as RNStyleSheet, View } from 'react-native'
import Reanimated, {
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated'
import { scheduleOnRN } from 'react-native-worklets'
import { useNavigation, useRouter } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { StyleSheet } from 'react-native-unistyles'
import { iconSize, space, type } from '@selfmp3/client'
import { stackMoves } from '../../ports/stackMoves'
import { quietNextStepTo } from '../../shell/pageStep'
import { useLayoutValue } from '../../shell/useLayout'
import { SearchField } from '../../ui/components/SearchField'
import { motionMs, useMotionReduced } from '../../ui/motion'
import { useValueStore } from '../../state/useValueStore'
import { EASE_OUT_POINTS, MOVE_MS } from '../../ui/motion.model'
import { PAGE_TOP_PHONE } from '../../ui/surfaces'
import { BeforeTypingCopy } from './SearchScreen'
import { Sparkle } from '../../ui/components/Icons'
import { useSmartOn } from '../smart/useSmartOn'
import {
  doorFlight,
  listenAsDoor,
  markDoorArrival,
  SEARCH_KEYBOARD,
  searchHints,
} from './searchDoor'

/** A field's place in the window: its top-left corner and its width. */
interface FieldFrame {
  readonly x: number
  readonly y: number
  readonly width: number
}

/** The way between Home's field and Search's: how far apart, and the two widths. */
interface Way {
  readonly dx: number
  readonly dy: number
  readonly from: number
  readonly to: number
}

/** Rising to open Search, or set at the top to come back down from it. */
type Flight = 'open' | 'back'

/** How far Home's page drifts up as it fades from under the rising field. */
const PAGE_DRIFT = 12

/**
 * How long after its move Home's field gives up on Search arriving and puts
 * itself back, so a Search that never came (or was already open) cannot
 * leave the field standing over the pages.
 */
const GIVE_UP_MS = 2000

function doorMove() {
  return {
    duration: motionMs(MOVE_MS.searchDoor),
    easing: Easing.bezier(...EASE_OUT_POINTS),
  }
}

/**
 * Home's half of the move between its search field and Search's
 * (`searchDoor.ts`). A phone only: a computer's field is the sidebar's row,
 * which opens the palette. With Reduce Motion, or in a browser, the field
 * simply opens Search.
 *
 * Pressed, the field is measured and a copy of Search's head is laid over
 * Home: the field rises into its place there and narrows as Cancel comes in
 * beside it, while Home fades and drifts up from under it. The copy's field
 * is a real one and takes the focus straight away, so the keyboard comes up
 * with the move rather than after it, and what Search shows before anything
 * is typed fades in under it on the way. Once the move has landed Search
 * arrives, drawn exactly as the copy's last frame, and once it has finished
 * arriving its own field takes the focus and the keyboard over.
 *
 * The copy is drawn over the pages by the shell (`SearchDoorLayer`), not in
 * Home: a field inside Home loses the keyboard as Search is pushed over it.
 *
 * Coming back, Search asks for the copy to be set at the top while it is
 * still over Home. Home is revealed in that state and plays the move
 * backwards.
 *
 * `doorRef` and `doorStyle` go on a view around the field, and `pageStyle` on
 * a view around the rest of the page.
 */
export function useSearchDoor(
  openSearch: () => void,
  wide: boolean,
): {
  doorRef: RefObject<View | null>
  doorStyle: ReturnType<typeof useAnimatedStyle>
  pageStyle: ReturnType<typeof useAnimatedStyle>
  open: () => void
} {
  const router = useRouter()
  const navigation = useNavigation()
  const reduced = useMotionReduced()
  const moves = stackMoves && !wide && !reduced
  const doorRef = useRef<View>(null)
  const [flight, setFlightState] = useState<Flight | null>(null)
  // Read by the press, the focus and Search's calls, which come between renders.
  const flightRef = useRef<Flight | null>(null)
  const setFlight = useCallback((next: Flight | null) => {
    flightRef.current = next
    setFlightState(next)
  }, [])
  /** 0 with the field in Home, 1 with it at the top of Search. */
  const progress = useSharedValue(0)
  /** 1 once the copy's place is known: the copy shows, and Home's own field hides. */
  const placed = useSharedValue(0)
  const way = useSharedValue<Way>({ dx: 0, dy: 0, from: 0, to: 0 })
  /** Where Home's field was pressed, kept for the way back. */
  const pressedAt = useRef<FieldFrame | null>(null)
  const measuring = useRef(false)
  const typed = useRef('')
  const givingUp = useRef<ReturnType<typeof setTimeout> | null>(null)

  const rest = useCallback(() => {
    if (givingUp.current !== null) clearTimeout(givingUp.current)
    givingUp.current = null
    measuring.current = false
    setFlight(null)
    placed.set(0)
    progress.set(0)
    typed.current = ''
  }, [setFlight, placed, progress])

  const arrive = useCallback(() => {
    quietNextStepTo('/search')
    markDoorArrival()
    const words = typed.current
    router.navigate(words.trim() ? { pathname: '/search', params: { q: words } } : '/search')
    givingUp.current = setTimeout(rest, GIVE_UP_MS)
  }, [router, rest])

  /**
   * The copy's field is laid out where Search's will be: the move can start.
   * Only rising: coming back, Home is under Search and out of the window,
   * where nothing measures true, so the way back is the way it came.
   */
  const land = useCallback(
    (at: FieldFrame) => {
      const from = pressedAt.current
      if (!from || flightRef.current !== 'open') return
      way.set({ dx: from.x - at.x, dy: from.y - at.y, from: from.width, to: at.width })
      placed.set(1)
      progress.set(
        withTiming(1, doorMove(), finished => {
          if (finished) scheduleOnRN(arrive)
        }),
      )
    },
    [way, placed, progress, arrive],
  )

  const open = useCallback(() => {
    // A second press while the field is being measured or on its way is the same press.
    if (flightRef.current !== null || measuring.current) return
    const node = doorRef.current
    if (!moves || !node) {
      openSearch()
      return
    }
    measuring.current = true
    node.measureInWindow((x, y, width) => {
      measuring.current = false
      if (flightRef.current !== null) return
      if (!(width > 0)) {
        openSearch()
        return
      }
      pressedAt.current = { x, y, width }
      setFlight('open')
    })
  }, [moves, openSearch, setFlight])

  useEffect(
    () =>
      listenAsDoor({
        settle: () => {
          if (flightRef.current === 'open') rest()
        },
        comeBack: () => {
          if (!moves || pressedAt.current === null) return false
          if (givingUp.current !== null) clearTimeout(givingUp.current)
          setFlight('back')
          progress.set(1)
          placed.set(1)
          givingUp.current = setTimeout(rest, GIVE_UP_MS)
          return true
        },
      }),
    [moves, progress, placed, rest, setFlight],
  )

  // Home in front again. Back from Search, the field comes down; any other
  // way (Search never came, a swipe back), the page is simply put right.
  useEffect(
    () =>
      navigation.addListener('focus', () => {
        if (flightRef.current === 'back') {
          if (givingUp.current !== null) clearTimeout(givingUp.current)
          givingUp.current = null
          progress.set(
            withTiming(0, doorMove(), finished => {
              if (finished) scheduleOnRN(rest)
            }),
          )
        } else if (flightRef.current === 'open') {
          rest()
        }
      }),
    [navigation, progress, rest],
  )

  const onType = useCallback((text: string) => {
    typed.current = text
  }, [])
  const drawn = useMemo(
    () =>
      flight === null ? null : (
        <DoorFlight
          rising={flight === 'open'}
          progress={progress}
          placed={placed}
          way={way}
          onLand={land}
          onType={onType}
        />
      ),
    [flight, progress, placed, way, land, onType],
  )
  // Before the frame is painted, so the copy and Home's own field never both
  // show, or neither.
  useLayoutEffect(() => {
    doorFlight.set(drawn)
  }, [drawn])
  useLayoutEffect(() => () => doorFlight.set(null), [])

  const doorStyle = useAnimatedStyle(() => ({ opacity: 1 - placed.value }))
  const pageStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.6], [1, 0], Extrapolation.CLAMP),
    transform: [{ translateY: -PAGE_DRIFT * progress.value }],
  }))

  return {
    doorRef,
    doorStyle,
    pageStyle,
    open,
  }
}

/**
 * Home's field on its way, over every page: the shell draws it above the
 * stack, under the mini player and the tab bar as a page is.
 */
export function SearchDoorLayer(): ReactNode {
  return useValueStore(doorFlight)
}

/**
 * The copy of Search's head the field travels through: laid out exactly as
 * Search lays its own out (`SearchScreen`'s head), with the field carried
 * from where it was pressed by a translation and a width. Rising, Search's
 * tags and recent songs fade in under it, drawn once the move is under way
 * so drawing them never holds up its start.
 */
function DoorFlight({
  rising,
  progress,
  placed,
  way,
  onLand,
  onType,
}: {
  rising: boolean
  progress: SharedValue<number>
  placed: SharedValue<number>
  way: SharedValue<Way>
  onLand: (at: FieldFrame) => void
  onType: (text: string) => void
}): ReactNode {
  const dense = useLayoutValue(layout => layout.dense)
  // The inset from its first layout: a safe-area view pads only a frame
  // later, and the field measured before that aimed at the status bar.
  const { top } = useSafeAreaInsets()
  const slot = useRef<View>(null)
  const landed = useRef(false)
  const [words, setWords] = useState('')
  const [listsDrawn, setListsDrawn] = useState(false)
  const asks = useSmartOn()
  const hints = searchHints(asks)

  const fieldStyle = useAnimatedStyle(() => {
    if (placed.value === 0) return { opacity: 0, width: '100%', transform: [] }
    const { dx, dy, from, to } = way.value
    const left = 1 - progress.value
    return {
      opacity: 1,
      width: to + (from - to) * left,
      transform: [{ translateX: dx * left }, { translateY: dy * left }],
    }
  })
  const cancelStyle = useAnimatedStyle(() => ({
    opacity: placed.value * interpolate(progress.value, [0.2, 1], [0, 1], Extrapolation.CLAMP),
    transform: [
      { translateX: interpolate(progress.value, [0.2, 1], [18, 0], Extrapolation.CLAMP) },
    ],
  }))
  const doorHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 0.45], [1, 0], Extrapolation.CLAMP),
  }))
  const searchHintStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0.35, 0.8], [0, 1], Extrapolation.CLAMP),
  }))
  const listsStyle = useAnimatedStyle(() => ({
    opacity: placed.value * interpolate(progress.value, [0.35, 1], [0, 1], Extrapolation.CLAMP),
  }))

  return (
    <View style={RNStyleSheet.absoluteFill}>
      <View style={[styles.head, { paddingTop: top + PAGE_TOP_PHONE }]}>
        <View
          ref={slot}
          style={styles.slot}
          onLayout={() => {
            if (landed.current) return
            landed.current = true
            slot.current?.measureInWindow((x, y, width) => {
              onLand({ x, y, width })
              if (rising) setListsDrawn(true)
            })
          }}
        >
          <Reanimated.View style={fieldStyle}>
            <SearchField
              {...SEARCH_KEYBOARD}
              autoFocus={rising}
              editable={rising}
              // Focused as it rises, as Search's is once it takes over:
              // the ring follows no focus events that come late or in turn.
              focusRing={rising}
              value={words}
              onChangeText={text => {
                setWords(text)
                onType(text)
              }}
              placeholder=""
              accessibilityLabel="Search"
              // Ask's sparkle rides up with the field, as both ends draw it.
              trailing={asks && words === '' ? <Sparkle size={iconSize.medium} /> : null}
            />
            {words === '' && hints.door === hints.search ? (
              <View pointerEvents="none" style={[styles.hints, dense && styles.hintsDense]}>
                <Reanimated.Text style={styles.hint} numberOfLines={1}>
                  {hints.door}
                </Reanimated.Text>
              </View>
            ) : words === '' ? (
              <View pointerEvents="none" style={[styles.hints, dense && styles.hintsDense]}>
                <Reanimated.Text style={[styles.hint, doorHintStyle]} numberOfLines={1}>
                  {hints.door}
                </Reanimated.Text>
                <Reanimated.Text
                  style={[styles.hint, styles.hintOver, searchHintStyle]}
                  numberOfLines={1}
                >
                  {hints.search}
                </Reanimated.Text>
              </View>
            ) : null}
          </Reanimated.View>
        </View>
        <Reanimated.Text style={[styles.cancel, cancelStyle]}>Cancel</Reanimated.Text>
      </View>
      {/* Typed into on the way, Search arrives with results instead. */}
      {listsDrawn && words === '' ? (
        <Reanimated.View pointerEvents="none" style={[styles.lists, listsStyle]}>
          <BeforeTypingCopy />
        </Reanimated.View>
      ) : null}
    </View>
  )
}

/** Where a field's words start: its edge, its padding, the magnifier and the gap after it. */
function wordsStart(padding: number): number {
  return 1.5 + padding + iconSize.medium + space.sm + 2
}

const styles = StyleSheet.create(theme => ({
  // As `SearchScreen`'s head, so the field lands exactly on Search's own.
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingHorizontal: space.lg,
  },
  slot: { flex: 1 },
  // On the page's own ground: Search arrives under it drawn the same, and
  // its translucent parts (the playing song's wash) must not show twice.
  lists: { flex: 1, backgroundColor: theme.colors.surface0 },
  cancel: { color: theme.colors.accent, fontSize: type.body, fontWeight: '600' },
  hints: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: wordsStart(space.lg),
    right: space.lg,
    justifyContent: 'center',
  },
  hintsDense: { left: wordsStart(space.md), right: space.md },
  hint: { color: theme.colors.textMuted, fontSize: type.body },
  hintOver: { position: 'absolute', left: 0, right: 0 },
}))
