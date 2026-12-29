import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Text, View } from 'react-native'
import { StyleSheet, useUnistyles } from 'react-native-unistyles'
import { blurLayer } from '../../ports/blurLayer'
import { activeLineIndex, lyricTextLines, type ParsedLyrics } from '@selfmp3/shared'
import { radius, withAlpha, space } from '@selfmp3/client'
import { usePlayerCommands, usePlayerPlaying, usePlayerProgress } from '../../player/PlayerProvider'
import { LYRIC_ANCHOR, LYRIC_LEAD, MANUAL_SCROLL_MS } from './nowPlaying.model'
import { glideToLine } from './lyricFollow.model'
import { blurReach, lineTone, lyricBlur, type LineTone } from './stageLyrics.model'
import { MOVE_MS } from '../../ui/motion.model'
import { rightClick, type PopoverAnchor } from '../../ui/rightClick'
import { motionMs, useMotionReduced } from '../../ui/motion'
import { ScrollView } from '../../ui/components/Scroll'
import { Press } from '../../ui/components/Press'
import { FadeEdges } from '../../ui/components/FadeEdges'

interface LyricsProps {
  parsed: ParsedLyrics
  roman: readonly string[] | null
  focus: boolean
  fontSize: number
  /** Room kept clear at the right for what the page floats there (Romaji, expand). */
  clearRight?: number
  /**
   * Shown before its song plays (a share link's page): no line is lit and a
   * click seeks nothing, since the player has another song or none.
   */
  still?: boolean
  /**
   * A timed line held on a phone, or right-clicked on a computer, at the
   * pointer (`useLineMenu`). Left out, a line only seeks.
   */
  onLineMenu?: (index: number, at: PopoverAnchor | null) => void
}

/**
 * The lyrics as a list that follows the song: a computer's Now Playing page,
 * the phone's words (`PhoneWords`) and a shared song's page.
 *
 * The line being sung stays at the same height on screen and the list moves
 * under it. Click a line to jump to it; right-click it, or hold it on a
 * phone, for its menu (`onLineMenu`). Scrolling by hand holds off the
 * centring for a few seconds, so reading ahead is not fought.
 *
 * The sung line is measured when it is scrolled to, not remembered from when
 * it last laid out. A romanized line under each one makes their heights
 * differ, and on the web a line that moves without changing size — a ♪ break
 * below lines whose font arrived late — reports no new layout at all, so a
 * remembered position puts the sung line off the screen after a seek.
 *
 * In Focus the type is larger and lines further from the sung one blur a
 * little.
 *
 * The position ticks several times a second but the sung line changes every
 * few seconds, so only this thin part reads the position. The list below it
 * is drawn again when the sung line changes, and each line only when its own
 * look does.
 */
export function StageLyrics(props: LyricsProps): ReactNode {
  const { position } = usePlayerProgress()
  const playing = usePlayerPlaying()
  const synced = props.parsed.synced && !props.still ? props.parsed.lines : null
  const active = synced ? activeLineIndex(synced, position, LYRIC_LEAD) : -1
  return <LyricsList {...props} active={active} following={synced !== null && playing} />
}

const LyricsList = memo(function LyricsList({
  parsed,
  roman,
  focus,
  fontSize,
  clearRight = 0,
  still = false,
  onLineMenu,
  active,
  following,
}: LyricsProps & { active: number; following: boolean }): ReactNode {
  const { theme } = useUnistyles()
  const player = usePlayerCommands()
  const scrollRef = useRef<ScrollView>(null)
  const contentRef = useRef<View>(null)
  const lineRefs = useRef<(View | null)[]>([])
  const [boxHeight, setBoxHeight] = useState(0)
  /**
   * Whether the words have been scrolled to the sung line once. Until then
   * they are drawn but not seen: before the box has been measured they sit at
   * its top with no room above them, and they landed there and then jumped
   * to the sung line a frame or two later.
   */
  const [placed, setPlaced] = useState(false)
  const [hovered, setHovered] = useState<number | null>(null)
  const [layoutTick, setLayoutTick] = useState(0)
  const [resumeTick, setResumeTick] = useState(0)
  // The words follow the song by scrolling, and a scroll is a move: with less
  // motion asked for they jump to the sung line instead of gliding to it.
  const reduced = useMotionReduced()
  /** The content's last size, so only a real change of it counts as re-laid. */
  const contentSize = useRef({ width: -1, height: -1 })
  const lastManual = useRef(0)
  const dragging = useRef(false)
  const resumeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const followingRef = useRef(following)
  /** The layout the words were last centred for: a new one is a jump, not a glide. */
  const centredFor = useRef(-1)
  /** The line the words were last scrolled to, so a seek can be told from the song moving on. */
  const shownLine = useRef(-1)
  const lineMenu = useRef(onLineMenu)
  useEffect(() => {
    lineMenu.current = onLineMenu
  })

  const clearResumeTimer = useCallback(() => {
    if (resumeTimer.current !== null) {
      clearTimeout(resumeTimer.current)
      resumeTimer.current = null
    }
  }, [])

  const scheduleResume = useCallback(
    (delay = MANUAL_SCROLL_MS) => {
      clearResumeTimer()
      if (!followingRef.current) return
      resumeTimer.current = setTimeout(() => {
        resumeTimer.current = null
        lastManual.current = 0
        setResumeTick(tick => tick + 1)
      }, delay)
    },
    [clearResumeTimer],
  )

  useEffect(() => {
    followingRef.current = following
    if (!following) {
      clearResumeTimer()
      return
    }
    if (lastManual.current > 0 && !dragging.current) {
      const remaining = MANUAL_SCROLL_MS - (Date.now() - lastManual.current)
      scheduleResume(Math.max(0, remaining))
    }
  }, [following, clearResumeTimer, scheduleResume])

  useEffect(() => clearResumeTimer, [clearResumeTimer])

  // Reading ahead by hand, in a browser: the wheel, a trackpad, a finger.
  // Only these hold off the centring — a scroll event alone is also what the
  // page's own scrolling and a change of layout send, and treating those as a
  // hand stopped the words following for four seconds after lyrics-only opened.
  useEffect(() => {
    const node = (
      scrollRef.current as unknown as { getScrollableNode?: () => unknown } | null
    )?.getScrollableNode?.() as
      | {
          addEventListener?: (type: string, listener: () => void, options?: object) => void
          removeEventListener?: (type: string, listener: () => void) => void
        }
      | undefined
    if (!node?.addEventListener || !node.removeEventListener) return undefined
    const byHand = (): void => {
      lastManual.current = Date.now()
      scheduleResume()
    }
    node.addEventListener('wheel', byHand, { passive: true })
    node.addEventListener('touchmove', byHand, { passive: true })
    return () => {
      node.removeEventListener?.('wheel', byHand)
      node.removeEventListener?.('touchmove', byHand)
    }
  }, [scheduleResume])

  /*
   * The blur comes on once the words have finished moving into Focus, not in
   * the same frame as the new size and the glide, where every blurred line
   * was one more thing for that frame to draw. Leaving Focus takes it off at
   * once — `blurring` below asks for Focus as well — which only makes the
   * move lighter; `settled` itself is put back after, ready for next time.
   *
   * One step at the end of the glide rather than a blur that ramps with it,
   * and that is on purpose: this is a browser-only effect. `ports/blurLayer`
   * is a CSS `filter` on the web and nothing at all on a phone or an iPad
   * (there is no per-view blur to give), so there is nothing to ramp on the
   * platform whose native driver could have ramped it, and on the web a
   * `filter` that changes on every one of forty lines for half a second is
   * the most expensive half-second on the page. A step that lands after the
   * move costs one repaint and is not seen arriving.
   */
  const [settled, setSettled] = useState(focus)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(focus), focus ? motionMs(MOVE_MS.stageMove) : 0)
    return () => clearTimeout(timer)
  }, [focus])

  const synced = parsed.synced ? parsed.lines : null
  const lines = lyricTextLines(parsed)

  useEffect(() => {
    if (!synced || boxHeight === 0) return
    const index = Math.max(0, active)
    const glide = glideToLine(shownLine.current, index)
    // Reading ahead by hand holds off the song moving on, but not a seek: that
    // is asking to see where the song now is.
    if (glide && (dragging.current || Date.now() - lastManual.current < MANUAL_SCROLL_MS)) {
      shownLine.current = index
      return
    }
    const line = lineRefs.current[index]
    const content = contentRef.current
    if (!line || !content) {
      setPlaced(true)
      return
    }
    // The words changed size — lyrics-only's larger type, romanization, a
    // font arriving — so every line moved: jump to the sung one rather than
    // glide the whole distance.
    const relaid = centredFor.current !== layoutTick
    centredFor.current = layoutTick
    shownLine.current = index
    clearResumeTimer()
    lastManual.current = 0
    line.measureLayout(
      content,
      (_x, y, _width, height) => {
        // The content's top padding is the anchor's own height, so centring
        // the line on the anchor is scrolling to the line's middle.
        scrollRef.current?.scrollTo({
          y: Math.max(0, y + height / 2),
          animated: glide && !relaid && !reduced,
        })
        setPlaced(true)
      },
      () => setPlaced(true),
    )
  }, [active, boxHeight, layoutTick, resumeTick, synced, reduced, clearResumeTimer])

  // Handed to every line, so they are the same functions from one drawing to
  // the next and a line whose look did not change is not drawn again.
  const register = useCallback((index: number, node: View | null) => {
    lineRefs.current[index] = node
  }, [])
  const seek = useCallback(
    (time: number) => {
      if (still) return
      dragging.current = false
      lastManual.current = 0
      clearResumeTimer()
      player.seekTo(time)
    },
    [still, player, clearResumeTimer],
  )
  // The same function from one drawing to the next, as `seek` is; none without a menu.
  const hasMenu = onLineMenu !== undefined
  const menu = useCallback(
    (index: number, at: PopoverAnchor | null) => lineMenu.current?.(index, at),
    [],
  )
  const hoverIn = useCallback((index: number) => setHovered(index), [])
  const hoverOut = useCallback(
    (index: number) => setHovered(current => (current === index ? null : current)),
    [],
  )

  const tones: Record<LineTone, string> = {
    plain: theme.colors.textSecondary,
    active: theme.colors.textPrimary,
    hovered: withAlpha(theme.colors.textPrimary, 0.72),
    past: withAlpha(theme.colors.textPrimary, 0.25),
    future: withAlpha(theme.colors.textPrimary, 0.4),
  }
  const blurring = focus && settled && synced !== null
  const reach = blurReach(boxHeight, fontSize)
  // Words that are not timed stay where they are laid out, once there is room above them.
  const seen = placed || (boxHeight > 0 && !synced)

  return (
    <FadeEdges style={styles.box}>
      <ScrollView
        ref={scrollRef}
        style={[styles.box, !seen && styles.unseen]}
        contentContainerStyle={{
          paddingTop: boxHeight * (synced ? LYRIC_ANCHOR : 0.14),
          paddingBottom: boxHeight * 0.55,
          paddingLeft: space.tight,
          paddingRight: space.tight + clearRight,
        }}
        showsVerticalScrollIndicator={false}
        scrollEventThrottle={64}
        onLayout={event => setBoxHeight(event.nativeEvent.layout.height)}
        // A drag on a phone. A browser's wheel and touch are listened for above:
        // a scroll event alone is also what a re-layout or our own scroll sends.
        onScrollBeginDrag={() => {
          dragging.current = true
          lastManual.current = Date.now()
          clearResumeTimer()
        }}
        onScrollEndDrag={() => {
          dragging.current = false
          lastManual.current = Date.now()
          scheduleResume()
        }}
        onMomentumScrollBegin={() => {
          lastManual.current = Date.now()
          clearResumeTimer()
        }}
        onMomentumScrollEnd={() => {
          dragging.current = false
          lastManual.current = Date.now()
          scheduleResume()
        }}
      >
        {/* What the lines are measured against. Its size changing — a font
            arriving, romanization turning on — re-centres the sung line. A
            layout that leaves its size as it was is not a change: counting
            those re-centred the words over and over while nothing had moved. */}
        <View
          ref={contentRef}
          onLayout={event => {
            const { width, height } = event.nativeEvent.layout
            const last = contentSize.current
            if (width === last.width && height === last.height) return
            contentSize.current = { width, height }
            setLayoutTick(tick => tick + 1)
          }}
        >
          {lines.map((text, index) => {
            const time = synced?.[index]?.time
            return (
              <LyricLine
                key={time === undefined ? index : `${time}-${index}`}
                index={index}
                text={text}
                sub={roman?.[index]}
                time={time}
                color={tones[lineTone(index, active, hovered, synced !== null)]}
                fontSize={fontSize}
                blur={blurring ? lyricBlur(index, active, reach) : 0}
                register={register}
                onSeek={seek}
                onMenu={hasMenu ? menu : undefined}
                onHoverIn={hoverIn}
                onHoverOut={hoverOut}
              />
            )
          })}
        </View>
      </ScrollView>
    </FadeEdges>
  )
})

/** One line of the words, drawn again only when its own text, colour, size or blur changes. */
const LyricLine = memo(function LyricLine({
  index,
  text,
  sub,
  time,
  color,
  fontSize,
  blur,
  register,
  onSeek,
  onMenu,
  onHoverIn,
  onHoverOut,
}: {
  index: number
  text: string
  sub: string | undefined
  time: number | undefined
  color: string
  fontSize: number
  blur: number
  register: (index: number, node: View | null) => void
  onSeek: (time: number) => void
  onMenu: ((index: number, at: PopoverAnchor | null) => void) | undefined
  onHoverIn: (index: number) => void
  onHoverOut: (index: number) => void
}): ReactNode {
  const keep = useCallback((node: View | null) => register(index, node), [register, index])
  const content = (
    <>
      <Text
        style={[
          styles.words,
          {
            color,
            fontSize,
            lineHeight: fontSize * 1.25,
            letterSpacing: text ? -0.01 * fontSize : 0.4 * fontSize,
          },
        ]}
      >
        {text || '♪'}
      </Text>
      {sub ? (
        <Text
          style={[
            styles.roman,
            {
              color,
              fontSize: fontSize * 0.7,
              lineHeight: fontSize * 0.7 * 1.3,
              marginTop: fontSize * 0.15,
            },
          ]}
        >
          {sub}
        </Text>
      ) : null}
    </>
  )
  const lineStyle = [styles.line, { paddingVertical: fontSize * 0.28 }, blurLayer(blur)]

  if (time === undefined) {
    return (
      <View ref={keep} style={lineStyle}>
        {content}
      </View>
    )
  }
  return (
    <Press
      feedback="dim"
      ref={keep}
      style={lineStyle}
      onPress={() => onSeek(time)}
      onLongPress={onMenu ? () => onMenu(index, null) : undefined}
      delayLongPress={onMenu ? MOVE_MS.longPress : undefined}
      {...rightClick(onMenu ? at => onMenu(index, at) : undefined)}
      onHoverIn={() => onHoverIn(index)}
      onHoverOut={() => onHoverOut(index)}
      accessibilityRole="button"
      accessibilityLabel={text || 'Music break'}
      accessibilityHint="Jump to this line"
    >
      {content}
    </Press>
  )
})

const styles = StyleSheet.create({
  box: { flex: 1, minHeight: 0 },
  unseen: { opacity: 0 },
  // As wide as its words, not the column: on a wide window the empty space
  // right of a line would otherwise light it up and jump to it.
  line: { borderRadius: radius.cover, alignSelf: 'flex-start', maxWidth: '100%' },
  words: { fontWeight: '700' },
  roman: { fontWeight: '500', fontStyle: 'italic', opacity: 0.8, letterSpacing: 0.2 },
})
