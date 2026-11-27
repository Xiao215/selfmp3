import { memo, useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import { Animated, Easing, View } from 'react-native'
import { StyleSheet, useUnistyles } from 'react-native-unistyles'
import Svg, { Circle, Path } from 'react-native-svg'
import type { Song } from '@selfmp3/shared'
import { darkPalette, radius, tagColors } from '@selfmp3/client'
import { useArt } from '../../offline/useArt'
import { Cover } from '../../ui/components/Cover'
import { Play } from '../../ui/components/Icons'
import { motionMs, nativeDriver, useFade, useMotionReduced } from '../../ui/motion'
import { MOVE_MS } from '../../ui/motion.model'
import { artShadow } from '../../ui/surfaces'

/** A tag's tile is this many times as wide as it is tall: the sleeve, and the record out of it. */
export const SLEEVE_ASPECT = 1.6

/** One turn of a playing record: 33⅓ to the minute. */
const TURN_MS = 1800

/** The record's grooves, as radii of a 100-wide disc. */
const GROOVES = [46, 43, 40, 37, 34, 31, 28, 25, 22]

/** An arc of light across the grooves, from one angle to another, in degrees. */
function sheen(from: number, to: number): string {
  const point = (r: number, deg: number): string => {
    const a = ((deg - 90) * Math.PI) / 180
    return `${(50 + r * Math.cos(a)).toFixed(2)} ${(50 + r * Math.sin(a)).toFixed(2)}`
  }
  return `M${point(20, from)} L${point(49, from)} A49 49 0 0 1 ${point(49, to)} L${point(20, to)} A20 20 0 0 0 ${point(20, from)}Z`
}
/**
 * Each arc of light is five thin slices, brightest in the middle, so its
 * edges fade the way light on vinyl does instead of ending in a hard line.
 */
const SHEEN = [
  ...[0.012, 0.024, 0.036, 0.024, 0.012].map((opacity, i) => ({
    d: sheen(24 + i * 9, 33 + i * 9),
    opacity,
  })),
  ...[0.009, 0.018, 0.027, 0.018, 0.009].map((opacity, i) => ({
    d: sheen(204 + i * 8, 212 + i * 8),
    opacity,
  })),
]

/**
 * A record's black, in both themes as records are: the dark theme's own card
 * and ground for the vinyl and the rim round its label, and the light that
 * plays on art.
 */
const DARK = darkPalette()
const RECORD = { vinyl: DARK.surface1, rim: DARK.surface0, shine: DARK.onArt } as const

/**
 * A record, drawn: black vinyl, its grooves, two arcs of light that show it
 * turning, and a label in the tag's colour, its Play in the dot's own ink. Only
 * the hole is the page showing through.
 */
const RecordDisc = memo(function RecordDisc({
  size,
  label,
}: {
  size: number
  label: string
}): ReactNode {
  const { theme } = useUnistyles()
  return (
    <Svg width={size} height={size} viewBox="0 0 100 100">
      <Circle cx={50} cy={50} r={50} fill={RECORD.vinyl} />
      {GROOVES.map(r => (
        <Circle
          key={r}
          cx={50}
          cy={50}
          r={r}
          fill="none"
          stroke={RECORD.shine}
          strokeOpacity={0.05}
          strokeWidth={0.7}
        />
      ))}
      {SHEEN.map(slice => (
        <Path key={slice.d} d={slice.d} fill={RECORD.shine} fillOpacity={slice.opacity} />
      ))}
      <Circle cx={50} cy={50} r={18} fill={RECORD.rim} />
      <Circle cx={50} cy={50} r={16.5} fill={label} />
      <Circle cx={50} cy={50} r={2.2} fill={theme.colors.surface0} />
    </Svg>
  )
})

/**
 * A tag's picture on All tags (Xiao's pick A3, 2026-10-02): the cover of its
 * lead song as a sleeve, and a record half out of it with the tag's colour on
 * its label. Playlists are square covers in a grid; a tag is a record, so the
 * two are told apart at a glance.
 *
 * `out` is the pointer resting on the tile, or the keyboard on it: the record
 * slides a little further out and turns, and Play shows on the label (pick G).
 * Rest is drawn by the layout; the move is only a transform, so a slow frame
 * cannot leave the record anywhere but where it belongs.
 *
 * `spinning` is this tag playing (I2 of the Oct 27 review): the record stands
 * out of its sleeve and turns at a record's speed, and on a pause it finishes
 * the turn it is on and stops. Under Reduce Motion it only stands out.
 */
export const TagSleeve = memo(function TagSleeve({
  song,
  hue,
  name,
  width,
  out,
  spinning,
}: {
  /** Whose cover the sleeve wears; none for a tag with no songs. */
  song: Song | null
  hue: number
  name: string
  width: number
  out: boolean
  /** This tag is what is playing. */
  spinning: boolean
}): ReactNode {
  const height = Math.round(width / SLEEVE_ASPECT)
  const disc = Math.round(height * 0.92)
  const art = useArt(height)
  const shown = useFade(out || spinning, MOVE_MS.record, MOVE_MS.record)
  const spin = useSpin(spinning)
  const motionStyle = useMemo(
    () => ({
      transform: [
        { translateX: shown.interpolate({ inputRange: [0, 1], outputRange: [0, disc * 0.06] }) },
      ],
    }),
    [shown, disc],
  )
  const turn = useMemo(
    () => ({
      transform: [
        { rotate: shown.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '60deg'] }) },
      ],
    }),
    [shown],
  )
  // Play on the label is for the pointer resting on it, never for a record already playing.
  const pointed = useFade(out && !spinning, MOVE_MS.record, MOVE_MS.record)
  const glyph = useMemo(() => ({ opacity: pointed }), [pointed])
  return (
    <View style={{ width, height }} pointerEvents="none">
      <Animated.View
        style={[
          styles.disc,
          { width: disc, height: disc, left: Math.round(width * 0.41), top: (height - disc) / 2 },
          motionStyle,
        ]}
      >
        <Animated.View style={spin}>
          <Animated.View style={turn}>
            <RecordDisc size={disc} label={tagColors(hue).dot} />
          </Animated.View>
        </Animated.View>
        <Animated.View style={[styles.glyph, glyph]}>
          <Play size={Math.max(12, Math.round(disc * 0.12))} color={tagColors(hue).onDot} />
        </Animated.View>
      </Animated.View>
      <View style={[styles.sleeve, { width: height, height }]}>
        <Cover
          uri={song ? art(song) : null}
          title={song ? song.album || song.title : name}
          // An empty tag's sleeve is in the tag's own colour, like its record's label.
          hue={song ? undefined : hue}
          size={height}
          radius={radius.cover}
        />
      </View>
    </View>
  )
})

/**
 * The turn of a record that is playing, as a transform: round and round while
 * `on`, and when it goes off, on to the end of the turn it is in and still
 * there, so it never snaps back to where it started.
 */
function useSpin(on: boolean): { transform: { rotate: Animated.AnimatedInterpolation<string> }[] } {
  const reduced = useMotionReduced()
  const [turn] = useState(() => new Animated.Value(0))
  useEffect(() => {
    let anim: Animated.CompositeAnimation | null = null
    let gone = false
    if (!on || reduced) {
      turn.stopAnimation(at => {
        if (gone || at === 0) return
        if (reduced) {
          turn.setValue(0)
          return
        }
        anim = Animated.timing(turn, {
          toValue: 1,
          duration: motionMs(Math.round((1 - at) * TURN_MS * 1.6)),
          easing: Easing.out(Easing.quad),
          useNativeDriver: nativeDriver,
        })
        anim.start(({ finished }) => {
          if (finished && !gone) turn.setValue(0)
        })
      })
      return () => {
        gone = true
        anim?.stop()
      }
    }
    // A loop plays each turn again from where it first started, so it starts
    // from the top: a stop that was still easing out is cut short there.
    turn.stopAnimation(() => {
      if (gone) return
      turn.setValue(0)
      anim = Animated.loop(
        Animated.timing(turn, {
          toValue: 1,
          duration: motionMs(TURN_MS),
          easing: Easing.linear,
          useNativeDriver: nativeDriver,
        }),
      )
      anim.start()
    })
    return () => {
      gone = true
      anim?.stop()
    }
  }, [on, reduced, turn])
  return useMemo(
    () => ({
      transform: [
        { rotate: turn.interpolate({ inputRange: [0, 1], outputRange: ['0deg', '360deg'] }) },
      ],
    }),
    [turn],
  )
}

const styles = StyleSheet.create(theme => ({
  disc: { position: 'absolute', borderRadius: radius.pill, ...artShadow(theme.colors, 'lean') },
  glyph: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
    // The triangle's weight sits left of its box; nudged so it looks centred on the label.
    paddingLeft: 2,
  },
  sleeve: {
    position: 'absolute',
    left: 0,
    top: 0,
    borderRadius: radius.cover,
    ...artShadow(theme.colors, 'lean'),
  },
}))
