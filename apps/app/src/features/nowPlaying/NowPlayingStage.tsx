import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import { Animated, Image, Text, useWindowDimensions, View } from 'react-native'
import Reanimated from 'react-native-reanimated'
import { StyleSheet, useUnistyles } from 'react-native-unistyles'
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router'
import type { NativeStackNavigationProp } from 'expo-router'
import Svg, { Defs, Ellipse, LinearGradient, RadialGradient, Rect, Stop } from 'react-native-svg'
import type { Song } from '@selfmp3/shared'
import { artistOr } from '@selfmp3/shared'
import type { Rgb } from '@selfmp3/client'
import {
  isRoomTrackId,
  motion,
  radius,
  rgba,
  type,
  withAlpha,
  iconSize,
  coverSize,
  space,
} from '@selfmp3/client'
import { fonts } from '../../ports/fonts'
import { ROW_COVER_SIZE } from '../../offline/coverStore'
import { useArt } from '../../offline/useArt'
import { usePlayer, usePlayerCommands, usePlayerProgress } from '../../player/PlayerProvider'
import { pressed } from '../../player/roomTransport'
import { setStageExit, useStageLeaving } from '../../shell/stageExit'
import { setStageArriving } from '../../shell/stageArrival'
import { stackMoves } from '../../ports/stackMoves'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { setStageIdle } from '../../shell/stageIdle'
import { useEscape } from '../../shell/useEscape'
import { Cover } from '../../ui/components/Cover'
import { useCrossfade } from '../../ui/components/CoverLight'
import { IconButton } from '../../ui/components/IconButton'
import { Segmented } from '../../ui/components/Segmented'
import { ChevronDown, Collapse, Expand, Next } from '../../ui/components/Icons'
import { SongMenu } from '../../ui/components/SongMenu'
import { TagPicker } from '../../ui/components/TagPicker'
import { SongAbout } from '../song/SongAbout'
import { SongTogether } from '../song/SongTogether'
import { songLink } from '../song/song.model'
import {
  contextLine,
  parseMode,
  parseTab,
  stageGeometry,
  TOOLS_CLEARANCE,
  upNextSeconds,
  type PageMode,
  type StageTab,
} from './nowPlaying.model'
import { useLayoutFlags } from '../../shell/useLayout'
import { PLAYER_BAR_HEIGHT } from '../../shell/PlayerBar'
import {
  ease,
  motionMs,
  nativeDriver,
  timing,
  useFade,
  useMotionReduced,
  usePresence,
} from '../../ui/motion'
import { MOVE_MS } from '../../ui/motion.model'
import { takeCoverHandoff, type CoverFrame } from '../../ui/coverHandoff'
import { StageLyrics } from './StageLyrics'
import { Moving, useStageMove } from './StageMove'
import { coverPose, stackedTabsTop, stageCover, wordsFrame, wordsPose } from './stageMove.model'
import { SongVisual } from './SongVisual'
import { useMotionSampler } from './useMotionSampler'
import { useCoverPalette } from './useCoverPalette'
import { useIdle } from './useIdle'
import { useLineMenu } from './useLineMenu'
import { useSongWords } from './useSongWords'
import { ArtistLinks } from './ArtistLinks'
import { putAway } from './leaveNowPlaying'
import { EmptyNowPlaying } from './EmptyNowPlaying'
import { canRomanize, RomanizeButton } from './LyricsTools'
import { SongTagsLine } from './SongTagsLine'
import { HEAD_LEFT } from './stageHead'
import { lyricsStatusText } from './stageLyrics.model'
import { useNowPlayingSong } from './useNowPlayingSong'
import { TaggingLine } from './TaggingLine'
import { useSvgId } from '../../ui/useSvgId'
import { useTagEditor, useTagging, type Tagging } from './useTagging'
import { tip } from '../../ui/tip'
import { artShadow, floating, label, smallTitle } from '../../ui/surfaces'
import { ScrollView } from '../../ui/components/Scroll'
import { Press } from '../../ui/components/Press'
import { Spinner } from '../../ui/components/Spinner'
import { MoreButton } from '../../ui/components/MoreMenu'
import { countUse } from '../usage/usage'
import { useFadeMotion } from '../../ui/rowMotion'
import { Fold } from '../../ui/components/Fold'

/**
 * The page for the song that is playing, on a computer.
 *
 * One page with two modes. **Stage** is what the bar opens: the artwork and
 * what the app knows about the song on the left, and the lyrics or the song's
 * details on the right (`C09`). **Focus** is the same page when only the
 * words matter: the cover glides into the header, the lyrics widen and grow,
 * and after a few still seconds the controls step aside. Up next is not here:
 * it is the rail the player bar opens beside whatever page is showing.
 *
 * A song with no lyrics is its visual (`C10`): the first tab reads Visual and
 * the visual takes the column the words would have had, so the page is laid
 * out exactly as a song with words lays it out. Focus gives the visual the
 * window as it gives the words the page.
 *
 * The page covers the sidebar but not the player bar, so play and pause never
 * move under your hand. Which tab and mode are showing live in the address.
 */
export function NowPlayingStage({
  alreadyOpen = false,
}: {
  alreadyOpen?: boolean
} = {}): ReactNode {
  const router = useRouter()
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>()
  const [settled, setSettled] = useState(alreadyOpen)
  if (alreadyOpen && !settled) setSettled(true)
  useEffect(() => {
    if (!stackMoves) return
    return navigation.addListener('transitionEnd', event => {
      if (!event.data.closing) setSettled(true)
    })
  }, [navigation])
  const params = useLocalSearchParams<{ tab?: string; mode?: string }>()
  const tab = parseTab(params.tab)
  const mode = parseMode(params.mode)
  const { song, onRemove, removeDialog } = useNowPlayingSong()
  // Asked here rather than on the stage, so a queue that runs out ends it too.
  const tagging = useTagging()

  const close = (): void => putAway(router)

  return (
    <>
      {song ? (
        <Stage
          song={song}
          tab={tab}
          mode={mode}
          tagging={tagging}
          alreadySettled={settled}
          onSettled={() => setSettled(true)}
          onClose={close}
          onRemove={onRemove}
          onTab={next => router.setParams({ tab: next })}
          onMode={next => router.setParams({ mode: next })}
        />
      ) : (
        <EmptyNowPlaying onClose={close} />
      )}
      {removeDialog}
    </>
  )
}

/**
 * Three soft blooms of the cover's own colours, drawn as radial gradients.
 *
 * They were three round views under `filter: 'blur(80px)'`, which is a
 * browser's filter and nothing at all on a phone: on an iPad the same three
 * views drew as hard-edged discs crossing the page (Xiao, 2026-09-21). A
 * gradient with no hard stop is the blur, in one element, on both — and the
 * same shape in both places, which the CSS filter never was.
 *
 * Each bloom keeps the place and the size the views had, as a share of the
 * page, and the reach past its edges that let the light run on under the bar.
 *
 * A song change crossfades the whole set: the colours cannot go on the native
 * driver, but two stacked sets of them can, and the page's colour was the one
 * part of a song change that hard-cut while everything else about it was gentle
 * (`useCrossfade`, which the page light needed first).
 */
function CoverGlow({ palette }: { palette: readonly Rgb[] }): ReactNode {
  const { layers, fade } = useCrossfade(palette, palette.map(rgba).join(' '))
  return (
    <>
      {layers.map((layer, index) => (
        <Animated.View
          key={layer.key}
          style={[styles.fill, index > 0 && { opacity: fade }]}
          pointerEvents="none"
        >
          <GlowBlooms palette={layer.value} />
        </Animated.View>
      ))}
    </>
  )
}

/** A plain style, not a sheet's: an `Svg` in a browser does not take a sheet's class. */
const UNCLIPPED = { overflow: 'visible' } as const

/** One palette's three blooms. */
function GlowBlooms({ palette }: { palette: readonly Rgb[] }): ReactNode {
  const id = useSvgId('glow')
  const ink = (index: number): Rgb => palette[index] ?? palette[0] ?? [0, 0, 0]
  const blooms = [
    { at: [0.23, 0.4], size: [0.34, 0.42], ink: ink(0), alpha: 0.5 },
    { at: [0.58, 0.8], size: [0.34, 0.36], ink: ink(1), alpha: 0.35 },
    { at: [0.93, 0.18], size: [0.28, 0.33], ink: ink(2), alpha: 0.5 },
  ] as const
  return (
    // Unclipped, so the blooms that reach past the page's edges carry on under
    // the bar instead of stopping at a straight line where it starts.
    <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 1 1" style={UNCLIPPED}>
      <Defs>
        {blooms.map((bloom, index) => (
          <RadialGradient key={index} id={`${id}${index}`} cx="0.5" cy="0.5" r="0.5">
            <Stop offset="0" stopColor={rgba(bloom.ink)} stopOpacity={bloom.alpha} />
            <Stop offset="0.55" stopColor={rgba(bloom.ink)} stopOpacity={bloom.alpha * 0.55} />
            <Stop offset="1" stopColor={rgba(bloom.ink)} stopOpacity={0} />
          </RadialGradient>
        ))}
      </Defs>
      {blooms.map((bloom, index) => (
        <Ellipse
          key={index}
          cx={bloom.at[0]}
          cy={bloom.at[1]}
          rx={bloom.size[0]}
          ry={bloom.size[1]}
          fill={`url(#${id}${index})`}
        />
      ))}
    </Svg>
  )
}

type CoverTravel = {
  transform: (
    | { translateX: Animated.AnimatedInterpolation<number> }
    | { translateY: Animated.AnimatedInterpolation<number> }
    | { scale: Animated.AnimatedInterpolation<number> }
  )[]
}

/**
 * The cover coming up from the player bar's (docs/ui-mock `M3`, 2), on the same
 * value as the page's own arrival so the two are one move rather than two.
 *
 * `from` is where the bar's cover was drawn, in window points; the page lays
 * this one out at `box`. A scale holds a view's centre still, so the travel is
 * centre to centre: at the start the cover's centre is carried to the bar
 * cover's and its side scaled to the bar cover's side, and at the end both are
 * nothing, which is the page's own pose. Both ends are straight lines in the
 * arrival, which is what the native driver can run.
 *
 * `box` is in the page's coordinates and `from` in the window's, and the two are
 * taken to be the same: this page covers the display from its top left corner
 * (it draws over the sidebar, and the shell's content area starts at the
 * window's origin). Should it ever be inset, the travel would be off by that
 * inset and the cover would arrive from slightly the wrong place.
 *
 * Nothing at all when nothing was handed over, and nothing worth running when
 * the navigator is sliding the page itself (an iPad): there the arrival is
 * already 1 and this rests at its end.
 */
function useCoverTravel(
  from: CoverFrame | null,
  box: { left: number; top: number; size: number },
  arrival: Animated.Value,
): CoverTravel | null {
  const { left, top, size } = box
  return useMemo(() => {
    if (from === null || size <= 0) return null
    const between = (a: number, b: number): Animated.AnimatedInterpolation<number> =>
      arrival.interpolate({ inputRange: [0, 1], outputRange: [a, b] })
    return {
      transform: [
        { translateX: between(from.x + from.size / 2 - (left + size / 2), 0) },
        { translateY: between(from.y + from.size / 2 - (top + size / 2), 0) },
        { scale: between(from.size / size, 1) },
      ],
    }
  }, [from, left, top, size, arrival])
}

function Stage({
  song,
  tab,
  mode,
  tagging,
  alreadySettled,
  onSettled,
  onClose,
  onRemove,
  onTab,
  onMode,
}: {
  song: Song
  tab: StageTab
  mode: PageMode
  tagging: Tagging
  alreadySettled: boolean
  onSettled: () => void
  onClose: () => void
  onRemove: (song: Song) => void
  onTab: (tab: StageTab) => void
  onMode: (mode: PageMode) => void
}): ReactNode {
  const { theme } = useUnistyles()
  // Under an iPad's status bar, not behind it; a computer's window has none.
  const { top } = useSafeAreaInsets()
  const { finePointer } = useLayoutFlags()
  const player = usePlayer()
  const router = useRouter()
  const navigation = useNavigation<NativeStackNavigationProp<Record<string, object | undefined>>>()
  const reduced = useMotionReduced()
  const alreadyHere =
    stackMoves && (reduced || alreadySettled || (navigation.getState?.()?.routes.length ?? 0) <= 1)
  const artFor = useArt()
  const lyrics = useSongWords(song)
  const uri = artFor(song)
  const palette = useCoverPalette(song, uri)
  const window = useWindowDimensions()
  const [size, setSize] = useState<{ width: number; height: number } | null>(null)
  // The song's ⋯ menu, the one its rows and its page have: without it the page
  // playing a song was the one place that song could not be removed or listed.
  const [menuOpen, setMenuOpen] = useState(false)
  const moreRef = useRef<View>(null)
  // The tag window opens over its button, as the song menu's does.
  const tagsButtonRef = useRef<View>(null)
  // The tag window hangs from its button, so play-and-tag raises it only once
  // the page has come to rest: measured mid-rise, it sat below its button.
  const [entered, setEntered] = useState(alreadyHere)
  if (alreadyHere && !entered) setEntered(true)
  // Focus has no tag button to hang it from: play-and-tag waits for the full page.
  const tagEditor = useTagEditor(tagging, entered && mode !== 'focus')

  const focus = mode === 'focus'
  const shownTab: StageTab = focus ? 'lyrics' : tab
  useEffect(() => {
    if (shownTab === 'lyrics') countUse('lyrics')
  }, [shownTab])
  // Only where a pointer can say it is still there: on a touch screen nothing
  // reports activity (`ports/activity`), so the bar went away and stayed away.
  const idle = useIdle(focus && finePointer)
  // The player bar steps aside too, and comes back when anything moves.
  useEffect(() => {
    setStageIdle(idle)
  }, [idle])
  useEffect(() => () => setStageIdle(false), [])

  // Where the navigator plays nothing (`stackMoves`: a browser, the desktop
  // app) the page comes up over the library itself and goes back down before
  // the route changes, rather than the router cutting between them. On an
  // iPad the native stack slides it up and down, and that is the whole move:
  // with both running, closing faded the page away over its own dark ground
  // and then slid that empty ground down off the library like a blind, which
  // looked like Home being drawn again from the top (Xiao's recording,
  // 2026-09-21).
  const [shown] = useState(() => new Animated.Value(stackMoves ? 1 : 0))
  // The page's arrival, as native nodes built once: made in the render, each
  // render dropped and rebuilt the animated node behind the whole page.
  const [arrival] = useState(() => ({
    translateY: shown.interpolate({ inputRange: [0, 1], outputRange: [24, 0] }),
    scale: shown.interpolate({ inputRange: [0, 1], outputRange: [0.985, 1] }),
  }))
  useEffect(() => {
    if (stackMoves) {
      // Under Reduce Motion (`animation: 'none'`), or when Stage mounts onto a
      // route that is already at rest (cold open, turning an iPad wide, or a
      // song loading after EmptyNowPlaying), the stack plays no slide and
      // never fires transitionStart or transitionEnd.
      if (alreadyHere) {
        setStageArriving(true)
        return () => setStageArriving(false)
      }
      // The navigator says when its slide starts and when it is over. Only it
      // knows: the slide begins when the native side is ready and runs on its
      // own clock, and a timer counted from here was a quarter of a second
      // early on an iPad. The end counts as a start too, should the start
      // have come before this was listening; if neither ever fires on an
      // already-focused route, hand off after `placeHandOff` (`useHeroGrow`).
      let lateStart: ReturnType<typeof setTimeout> | null = null
      let lateEnd: ReturnType<typeof setTimeout> | null = null
      if (navigation.isFocused?.() !== false) {
        lateStart = setTimeout(() => setStageArriving(true), MOVE_MS.placeHandOff)
        lateEnd = setTimeout(() => {
          onSettled()
          setStageArriving(true)
          setEntered(true)
        }, MOVE_MS.placeHandOff + MOVE_MS.nowPlaying)
      }
      const offStart = navigation.addListener('transitionStart', event => {
        if (event.data.closing) return
        if (lateStart) clearTimeout(lateStart)
        setStageArriving(true)
      })
      const offEnd = navigation.addListener('transitionEnd', event => {
        if (event.data.closing) return
        if (lateStart) clearTimeout(lateStart)
        if (lateEnd) clearTimeout(lateEnd)
        onSettled()
        setStageArriving(true)
        setEntered(true)
      })
      return () => {
        if (lateStart) clearTimeout(lateStart)
        if (lateEnd) clearTimeout(lateEnd)
        offStart()
        offEnd()
        setStageArriving(false)
      }
    }
    setStageArriving(true)
    /*
     * These two run their own `Animated.timing` rather than going through
     * `timing`: what happens at their end has to be told whether they landed.
     * The exit changes the route, and a route change is not something to do on
     * an exit that was stopped part-way — the page is still there. `motionMs`
     * is how they answer Reduce Motion instead.
     */
    Animated.timing(shown, {
      toValue: 1,
      duration: motionMs(MOVE_MS.stageEnter),
      easing: ease.out,
      useNativeDriver: nativeDriver,
    }).start(() => setEntered(true))
    setStageExit(done => {
      Animated.timing(shown, {
        toValue: 0,
        duration: motionMs(MOVE_MS.stageLeave),
        easing: ease.in,
        useNativeDriver: nativeDriver,
      }).start(({ finished }) => done(finished))
    })
    return () => {
      setStageExit(null)
      setStageArriving(false)
    }
  }, [shown, navigation, alreadyHere, onSettled])
  const width = size?.width ?? window.width
  // The page runs on under the player bar (`stagePage`), so what it lays out
  // in is its own height less the bar's, whether the bar is showing or not.
  const height = (size?.height ?? window.height) - PLAYER_BAR_HEIGHT
  const drawnAt = `${width}x${height}`
  const geometry = useMemo(() => stageGeometry(width, height, top), [width, height, top])
  // Nothing laid out moves between the modes: each piece is laid out where the
  // mode puts it and carried there (stageMove.model.ts says why).
  const move = useStageMove(focus)
  const frame = wordsFrame(width, geometry, focus ? 1 : 0)

  // Escape asks the mode when it is pressed, so the page listens once rather
  // than taking the listener off and putting it back on every render.
  const escape = useRef(onClose)
  useEffect(() => {
    escape.current = focus ? () => onMode('stage') : onClose
  })
  const onEscape = useCallback(() => escape.current(), [])
  useEscape(true, onEscape)
  const leaving = useStageLeaving()

  const words = lyrics.words
  // A line held or right-clicked: Share from here, Play from here, Copy line.
  const lineMenu = useLineMenu(song, words)
  // Not while offline: the words may exist, and there is text to say why they are not here.
  const noLyrics = words.status === 'missing' && !words.offline
  // Only on its own tab: Details is text, and wants the calm ground.
  const showVisual = noLyrics && shownTab === 'lyrics'
  const box = stageCover(geometry)
  /*
   * The visual does not glide between the column and the window: a canvas
   * stretched from one to the other is a smear, and one resized every frame
   * is a redraw at a new size every frame. It is laid out where the mode puts
   * it and fades in there, over the half-second the cover takes to travel.
   *
   * Arriving and leaving are the presence: it is kept for its own fade out
   * rather than being taken away in one frame, and — the point of a presence
   * over a value set to 0 in an effect — its first frame is already the frame
   * the fade starts at. Started from an effect it painted once at full
   * strength, in its new place, before being pulled back to nothing.
   */
  const visualPresence = usePresence(showVisual, MOVE_MS.stageVisual, motion.fast, {
    easeIn: ease.out,
  })
  // Following the music only while the visual is there, its fade out included:
  // Details has no visual, so it neither fetches the curve nor asks to listen.
  const sampler = useMotionSampler(song, visualPresence.mounted)
  /*
   * And the same fade again when the mode changes, because the mode is what
   * moves it: it is re-laid in the other place in one frame, so it fades in
   * there too. A value of its own, multiplied into the presence's, since the
   * presence is about being there at all and this is about having moved.
   */
  const [replaced] = useState(() => new Animated.Value(1))
  const placedFor = useRef(focus)
  useEffect(() => {
    if (placedFor.current === focus) return
    placedFor.current = focus
    replaced.setValue(0)
    timing(replaced, 1, MOVE_MS.stageVisual, undefined, { easing: ease.out })
  }, [focus, replaced])
  const [visualFade] = useState(() => Animated.multiply(visualPresence.progress, replaced))
  const tabs: readonly (readonly [StageTab, string])[] = [
    ['lyrics', noLyrics ? 'Visual' : 'Lyrics'],
    ['about', 'Details'],
  ]
  /*
   * The chrome while nothing moves. One value for all of it — the head, the
   * cover, the tool rows, the expand button and the lift of the Up next card —
   * so the page quietens as one thing rather than six switching off in the same
   * frame. Out slowly: the viewer is reading lyrics and nothing should catch the
   * eye going. Back at once, because a hand has reached for something.
   */
  const chromeShown = useFade(!idle, MOVE_MS.idleIn, MOVE_MS.idleOut)
  const [chrome] = useState(() => ({ opacity: chromeShown }))
  // Where the player bar's cover was a moment before it pushed this route, taken
  // once: a second page asking finds nothing, and so does a page opened any other
  // way (an address, a lock-screen tap), which is why there is a pose without it.
  const [handed] = useState(takeCoverHandoff)
  const coverTravel = useCoverTravel(handed, box, shown)
  // The title is not a row's own tap target, so it opens the song (Phase 5).
  // Pushed over the page, as a tag or an artist is, so back comes to it again.
  const openSong = (): void => router.push(songLink(song.id))

  const tabList = (
    <Segmented
      tabs
      size="small"
      ground="translucent"
      label="Show"
      value={shownTab}
      options={tabs.map(([value, label]) => ({ value, label }))}
      onChange={onTab}
      style={styles.tabs}
    />
  )
  // Stacked (`T05`), the tabs leave the head for a row under the cover, with
  // Romaji and expand at its other end.
  const tabsRow = geometry.stacked && !focus ? stackedTabsTop(geometry) : null

  return (
    <Animated.View
      // Going back down, it takes no touches (`stageExit.ts`).
      pointerEvents={leaving ? 'none' : 'auto'}
      style={[
        styles.page,
        styles.stagePage,
        {
          opacity: shown,
          transform: [{ translateY: arrival.translateY }, { scale: arrival.scale }],
        },
      ]}
      accessibilityLabel={`Now playing: ${song.title}`}
      onLayout={event => {
        const { width: w, height: h } = event.nativeEvent.layout
        setSize(current =>
          current?.width === w && current.height === h ? current : { width: w, height: h },
        )
      }}
    >
      {/* The cover's own colours as light behind everything. Sized by the page
          above the bar, as it always was; the light reaches past the edges so
          it runs on under the bar for when Focus puts it away. Both drawings
          are keyed by the page's size: on iOS an Svg keeps the shapes it worked
          out at its first size, so a turned iPad drew the old page's light and
          shade with a hard edge where that page ended. */}
      <View key={drawnAt} pointerEvents="none" style={[styles.fill, { bottom: PLAYER_BAR_HEIGHT }]}>
        <CoverGlow palette={palette} />
      </View>
      {/* Stage darkens toward the words so they sit on something calm; Focus evenly. */}
      <Moving move={move} pose={m => ({ opacity: 1 - m })} pointerEvents="none" style={styles.fill}>
        <Svg key={drawnAt} width="100%" height="100%">
          <Defs>
            <LinearGradient id="np-shade" x1="0" y1="0" x2="1" y2="0">
              <Stop offset="0" stopColor={theme.colors.surface0} stopOpacity={0.35} />
              <Stop offset="0.55" stopColor={theme.colors.surface0} stopOpacity={0.82} />
              <Stop offset="1" stopColor={theme.colors.surface0} stopOpacity={0.82} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#np-shade)" />
        </Svg>
      </Moving>
      <Moving
        move={move}
        pose={m => ({ opacity: m })}
        pointerEvents="none"
        style={[styles.fill, { backgroundColor: withAlpha(theme.colors.surface0, 0.55) }]}
      />

      {/* Laid out at the stage's size always, and scaled into the header for
          Focus: its artwork and its shadow shrink with it. The travel from the
          player bar, and the idle fade, are the wrapper's: the pose system
          carries the piece between the two modes and owns every transform it
          puts on it, so a second, outer transform is the one place another move
          can be added without the two writing over each other. */}
      <Animated.View
        style={[
          styles.coverLift,
          { left: box.left, top: box.top, width: box.size, height: box.size },
          chrome,
          coverTravel,
        ]}
      >
        <Moving
          move={move}
          pose={m => coverPose(box, m, { left: HEAD_LEFT, inset: geometry.inset })}
          style={styles.cover}
        >
          {uri ? (
            <Image source={{ uri }} style={styles.coverImage} resizeMode="cover" />
          ) : (
            // `uri` itself, not null: a cover still on its way is a quiet tile, not a letter.
            <Cover uri={uri} title={song.album || song.title} size={box.size} />
          )}
        </Moving>
      </Animated.View>

      {focus ? null : (
        <View
          style={[
            styles.meta,
            geometry.stacked
              ? // Beside the cover, as a tag page's name is.
                {
                  left: box.left + box.size + geometry.gutter,
                  top: box.top + 16,
                  right: geometry.right,
                }
              : {
                  left: geometry.pad,
                  top: box.top + box.size + 24,
                  width: Math.max(geometry.column, 280),
                },
          ]}
        >
          <Text
            style={[
              styles.title,
              {
                fontSize: geometry.title,
                lineHeight: geometry.title * 1.15,
                letterSpacing: -0.02 * geometry.title,
              },
            ]}
            numberOfLines={2}
            onPress={openSong}
            accessibilityRole="link"
            accessibilityLabel={`${song.title}: song details`}
            testID="now-playing-info"
          >
            {song.title}
          </Text>
          <Text style={styles.byline} numberOfLines={1}>
            <ArtistLinks artist={song.artist} />
            {[song.album, song.year]
              .filter(Boolean)
              .map(part => ` · ${part}`)
              .join('')}
          </Text>
          {/* Each tag is a place of its own: its chip opens its page. */}
          <SongTagsLine
            song={song}
            onOpen={href => router.navigate(href)}
            onEdit={tagEditor.toggle}
            editing={tagEditor.shown}
            editRef={tagsButtonRef}
          />
          <Fold open={tagging.on}>
            <TaggingLine line={tagging.line} onStop={tagging.stop} />
          </Fold>
        </View>
      )}

      {/* No words: the visual takes the words' column, and Focus gives it the
          window — the two places the words themselves have. */}
      {visualPresence.mounted ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.visual,
            focus
              ? styles.visualFull
              : {
                  left: frame.left,
                  right: frame.right,
                  top: frame.top,
                  // Clear of the bar by the margin it keeps on the right.
                  bottom: PLAYER_BAR_HEIGHT + geometry.right,
                  borderRadius: radius.cardLg,
                },
            { opacity: visualFade },
          ]}
        >
          <SongVisual song={song} sampler={sampler} cover={uri} />
        </Animated.View>
      ) : null}

      {/* At the mode's own width from the first frame, slid from where the
          other mode had it. In Focus it runs to the foot of the window, under
          the bar, so the bar stepping aside does not change its height — which
          would move the sung line and re-centre every word. */}
      <Moving
        move={move}
        pose={m => wordsPose(width, geometry, focus, m)}
        style={[
          styles.words,
          {
            left: frame.left,
            right: frame.right,
            top: frame.top,
            bottom: focus ? 0 : PLAYER_BAR_HEIGHT,
          },
        ]}
      >
        {shownTab === 'lyrics' ? (
          words.status === 'lyrics' ? (
            <StageLyrics
              parsed={words.parsed}
              roman={words.roman}
              focus={focus}
              fontSize={focus ? geometry.focusLyric : geometry.lyric}
              // Beside the cover the Romaji pill and the expand button share
              // the words' right edge: long lines ran under them.
              clearRight={!focus && tabsRow === null ? TOOLS_CLEARANCE : 0}
              onLineMenu={lineMenu.onLineMenu}
            />
          ) : noLyrics ? null : (
            <View style={styles.status}>
              {words.status === 'loading' ? <Spinner /> : null}
              <Text style={styles.statusText}>{lyricsStatusText(words)}</Text>
            </View>
          )
        ) : (
          <ScrollView contentContainerStyle={styles.about}>
            {/* You and the song first; what the file is, quietly, under it. */}
            <View style={styles.aboutBody}>
              <SongTogether song={song} />
              <SongAbout
                song={song}
                plays={false}
                sound={false}
                testID="now-playing-fix-metadata"
              />
            </View>
          </ScrollView>
        )}
      </Moving>
      {lineMenu.menu}

      <Animated.View style={[styles.head, { top }, chrome]}>
        <IconButton
          onPress={focus ? () => onMode('stage') : onClose}
          label={focus ? 'Back to the full page' : 'Close now playing'}
          caption={focus ? 'Back to the full page' : 'Close'}
        >
          <ChevronDown size={iconSize.large} color={theme.colors.textSecondary} />
        </IconButton>
        {focus ? (
          <View style={styles.headSong} pointerEvents="none">
            <Text style={styles.headTitle} numberOfLines={1}>
              {song.title}
            </Text>
            <Text style={styles.headArtist} numberOfLines={1}>
              {artistOr(song.artist)}
            </Text>
          </View>
        ) : (
          <>
            <Text style={styles.context} pointerEvents="none">
              {contextLine(player.queue.index, player.queue.items.length)}
            </Text>
            {/* Nothing beside the tabs that only one of them has: it pushed
                them along as they were switched. */}
            {geometry.stacked ? null : tabList}
            {/* Last at the top right, where the song's page keeps its ⋯. A
                friend's song in a room has nothing in it here: the page
                already says whose it is, and the bar has the rest. */}
            {isRoomTrackId(song.id) ? null : (
              <View style={geometry.stacked ? styles.moreAlone : null}>
                <MoreButton
                  name={song.title}
                  filled={false}
                  anchorRef={moreRef}
                  active={menuOpen}
                  onPress={() => setMenuOpen(open => !open)}
                  testID="now-playing-more"
                />
              </View>
            )}
          </>
        )}
      </Animated.View>

      {tabsRow !== null ? (
        <Animated.View style={[styles.tools, chrome, { top: tabsRow, left: geometry.pad }]}>
          {tabList}
        </Animated.View>
      ) : null}

      {shownTab === 'lyrics' && canRomanize(lyrics) ? (
        <Animated.View
          style={[
            styles.tools,
            chrome,
            focus
              ? { top: top + 15, right: 66 }
              : tabsRow !== null
                ? { top: tabsRow + 4, right: geometry.right + 52 }
                : { top: height - 48, right: geometry.right },
          ]}
        >
          <RomanizeButton lyrics={lyrics} />
        </Animated.View>
      ) : null}

      {/* The fade is the wrapper's: a Pressable's style function cannot carry an
          animated value, so the place goes there and the button keeps its look. */}
      {shownTab === 'lyrics' ? (
        <Animated.View
          style={[
            styles.expandAt,
            chrome,
            focus
              ? { top: top + 12, right: 20 }
              : { top: tabsRow ?? top + 68, right: geometry.right },
          ]}
        >
          <Press
            onPress={() => onMode(focus ? 'stage' : 'focus')}
            accessibilityRole="button"
            accessibilityLabel={
              focus
                ? 'Back to the full page'
                : showVisual
                  ? 'Show only the visual'
                  : 'Show only the words'
            }
            {...tip(focus ? 'Back to the full page' : showVisual ? 'Visual' : 'Lyrics')}
            style={({ pressed }) => [styles.expand, pressed && styles.expandPressed]}
          >
            {focus ? (
              <Collapse size={iconSize.medium} color={theme.colors.textSecondary} />
            ) : (
              <Expand size={iconSize.medium} color={theme.colors.textSecondary} />
            )}
          </Press>
        </Animated.View>
      ) : null}

      <StageUpNext
        upNext={player.songs[player.queue.index + 1]}
        repeatOne={player.queue.repeat === 'one'}
        right={geometry.right}
        bottom={PLAYER_BAR_HEIGHT + (focus ? 28 : 64)}
        chromeShown={chromeShown}
      />

      <TagPicker
        song={tagEditor.shown ? song : null}
        onClose={tagEditor.close}
        anchorRef={tagsButtonRef}
      />
      <SongMenu
        song={menuOpen ? song : null}
        anchorRef={moreRef}
        onClose={() => setMenuOpen(false)}
        context="nowPlaying"
        onRemove={onRemove}
      />
    </Animated.View>
  )
}

/**
 * "Next · in 12 s", near a song's end.
 *
 * The one part of the page that reads where the song has got to, so it asks
 * for that itself: when the page asked, every tick redrew all of it — the
 * glow's 80px blur, the gradient, the tags — to change one number here.
 */
function StageUpNext({
  upNext,
  repeatOne,
  right,
  bottom,
  chromeShown,
}: {
  upNext: Song | undefined
  repeatOne: boolean
  right: number
  bottom: number
  /**
   * The page's chrome, 1 there and 0 gone. The card does not go with it — it is
   * what the viewer is being told — but it rides down into the room the player
   * bar leaves, on the same value, so the page quietens as one move.
   */
  chromeShown: Animated.Value
}): ReactNode {
  const { theme } = useUnistyles()
  const player = usePlayerCommands()
  const artFor = useArt(ROW_COVER_SIZE)
  const progress = usePlayerProgress()
  // It fades in near a song's end and out as the next one starts.
  const fade = useFadeMotion()
  const [lowered] = useState(() => ({
    transform: [
      {
        translateY: chromeShown.interpolate({
          inputRange: [0, 1],
          outputRange: [PLAYER_BAR_HEIGHT, 0],
        }),
      },
    ],
  }))
  const nextIn = upNextSeconds({
    hasNext: upNext !== undefined,
    repeatOne,
    duration: progress.duration,
    position: progress.position,
  })
  return (
    // The ride down is the place's and the sink the card's: two transforms, two views.
    <Animated.View style={[styles.upNextAt, { right, bottom }, lowered]} pointerEvents="box-none">
      {upNext && nextIn !== null ? (
        <Reanimated.View {...fade}>
          <Press
            depth="row"
            onPress={() => pressed('next', player.next)}
            accessibilityRole="button"
            accessibilityLabel={`Skip to the next song: ${upNext.title}`}
            style={styles.upNext}
          >
            <Cover
              uri={artFor(upNext)}
              title={upNext.album || upNext.title}
              size={coverSize.rowDense}
            />
            <View style={styles.upNextText}>
              <Text style={styles.upNextLabel}>{`Next · in ${nextIn} s`}</Text>
              <Text style={styles.upNextTitle} numberOfLines={1}>
                {upNext.title}
              </Text>
              <Text style={styles.upNextArtist} numberOfLines={1}>
                {artistOr(upNext.artist)}
              </Text>
            </View>
            <Next size={iconSize.item} color={theme.colors.textSecondary} />
          </Press>
        </Reanimated.View>
      ) : null}
    </Animated.View>
  )
}

const styles = StyleSheet.create(theme => ({
  page: { flex: 1, overflow: 'hidden', backgroundColor: theme.colors.surface0 },
  /*
   * The page reaches down under the player bar, which the shell draws over it.
   * Focus puts the bar away by fading it rather than taking it out: taking it
   * out made the page 84px taller and back again at every still mouse, and
   * each time the lyrics measured a new height, re-centred and redrew every
   * line. Now the page is one height, and what shows where the bar was is the
   * page's own light rather than the frame behind it.
   */
  stagePage: { marginBottom: -PLAYER_BAR_HEIGHT },
  fill: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  head: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.md,
    paddingLeft: HEAD_LEFT,
    paddingRight: 20,
    zIndex: 4,
  },
  // Beside the chevron, however far the row starts.
  headSong: { position: 'absolute', left: 96 + HEAD_LEFT, top: 12, maxWidth: '40%' },
  headTitle: { color: theme.colors.textPrimary, fontSize: type.body, fontWeight: '700' },
  headArtist: { color: theme.colors.textSecondary, fontSize: type.small },
  context: {
    position: 'absolute',
    left: 0,
    right: 0,
    textAlign: 'center',
    color: theme.colors.textMuted,
    fontSize: type.small,
  },
  // Centred on the row like the ⋯ beside it: the control holds itself to the
  // top of a row (`alignSelf: 'flex-start'`), which put it above the ⋯ here.
  tabs: { marginLeft: 'auto', alignSelf: 'center' },
  // Stacked, the tabs have gone down under the cover and nothing pushes it right.
  moreAlone: { marginLeft: 'auto' },
  // The box the cover is laid out in: where the stage puts it, and where its
  // travel from the player bar and the idle fade are applied.
  coverLift: { position: 'absolute', zIndex: 3 },
  cover: {
    width: '100%',
    height: '100%',
    overflow: 'hidden',
    ...artShadow(theme.colors),
  },
  coverImage: { width: '100%', height: '100%' },
  meta: { position: 'absolute', zIndex: 2, gap: space.snug },
  // The display face, which carries its own weight: never bold it.
  title: { color: theme.colors.textPrimary, fontFamily: fonts.display },
  byline: { color: theme.colors.textSecondary, fontSize: type.sub, marginTop: -4 },
  words: { position: 'absolute', zIndex: 1 },
  status: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 9,
  },
  statusText: { color: theme.colors.textMuted, fontSize: type.sub },
  visual: { position: 'absolute', overflow: 'hidden', zIndex: 1 },
  visualFull: { left: 0, right: 0, top: 0, bottom: 0 },
  about: { paddingTop: space.md, paddingHorizontal: space.xs, paddingBottom: 40 },
  aboutBody: { maxWidth: 720, paddingHorizontal: 18, gap: 36 },
  tools: { position: 'absolute', zIndex: 4, flexDirection: 'row', gap: space.tight },
  expandAt: { position: 'absolute', zIndex: 4 },
  expand: {
    width: 36,
    height: 36,
    borderRadius: radius.pill,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.colors.veil,
  },
  expandPressed: { backgroundColor: theme.colors.veilPressed },
  upNextAt: { position: 'absolute', zIndex: 5 },
  upNext: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.snug,
    paddingVertical: space.sm,
    paddingLeft: space.sm,
    paddingRight: space.md,
    borderRadius: radius.card,
    // It floats over the stage, so it is glass and casts the one shadow.
    backgroundColor: theme.colors.glass,
    ...floating(theme.colors),
  },
  upNextText: { minWidth: 0, maxWidth: 220 },
  upNextLabel: {
    ...label(theme.colors),
    fontVariant: ['tabular-nums'],
  },
  upNextTitle: smallTitle(theme.colors),
  upNextArtist: { color: theme.colors.textMuted, fontSize: type.small },
}))
