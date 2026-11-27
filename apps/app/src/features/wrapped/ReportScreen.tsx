import { useCallback, useMemo, useRef, useState } from 'react'
import type { ReactNode, RefObject } from 'react'
import { Image, Text, View } from 'react-native'
import { StyleSheet, useUnistyles } from 'react-native-unistyles'
import { useLocalSearchParams } from 'expo-router'
import type { WrappedRange } from '@selfmp3/shared'
import {
  failureText,
  type,
  useLibrary,
  withAlpha,
  type ServerConnection,
  iconSize,
  space,
} from '@selfmp3/client'
import { ServerAway } from '../../connection/ServerAway'
import { useConnection } from '../../connection/ConnectionProvider'
import { useServerDirect } from '../../connection/useServerDirect'
import { useArt } from '../../offline/useArt'
import { ROW_COVER_SIZE } from '../../offline/coverStore'
import { canSaveLook, saveLook } from '../../ports/saveLook'
import { ChromeSpacer } from '../../shell/ChromeSpacer'
import { useLayoutFlags } from '../../shell/useLayout'
import { useContentWidthValue } from '../../shell/contentWidth'
import { COLUMN_WIDTH } from '../../shell/widths'
import { useAccent } from '../../ui/accent'
import { useBackTo } from '../../ui/useBackTo'
import { BackButton } from '../../ui/components/BackButton'
import { EmptyState } from '../../ui/components/EmptyState'
import { PageLoading } from '../../ui/components/PageLoading'
import { NoticeCard } from '../../ui/components/NoticeCard'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Download, Play } from '../../ui/components/Icons'
import { SafeAreaView } from '../../ui/components/SafeAreaView'
import { Segmented } from '../../ui/components/Segmented'
import { Select } from '../../ui/components/Select'
import { floating, pageFrame } from '../../ui/surfaces'
import { WrittenReport } from '../smart/WrittenReport'
import { useStatsFor, useStatsSongs, useWrappedFor } from '../stats/statsSource'
import { LOOK_VIEWS } from './looks'
import { Scaled } from './looks/Scaled'
import { LookSketch } from './looks/Sketch'
import {
  lookInk,
  LOOK_LABELS,
  looksFor,
  lookToDraw,
  type LookId,
  type LookInput,
} from './looks.model'
import { emptyHint, emptyTitle, longerRanges, tryLabel, shareFileName } from './wrapped.model'
import { isStatsPeriod, periodLabel, STATS_PERIODS, statsRangeFor } from '../stats/stats.model'
import { ScrollView } from '../../ui/components/Scroll'
import { Press } from '../../ui/components/Press'
import { Spinner } from '../../ui/components/Spinner'
import { SHOWS_WHEN_REACHABLE } from '../library/library.model'

/** How wide a portrait look is drawn on a computer: its board's own width, near enough. */
const PORTRAIT_ON_COMPUTER = 480
const FRONT_PAGE_MAX = 1120

/**
 * The month as a page (docs/ui-mock `P33`–`P37`, `C16`): the period as one
 * picture, in a look chosen above it. A computer opens on the newspaper front
 * page, a phone on Paper (looks.model.ts), and either keeps the window chosen
 * — a week, a month, all time — as the looks change.
 *
 * Stats are the server's and nobody else's (statsSource.ts), so a cloud
 * library asks its server directly; when that server cannot be reached the
 * page keeps its controls and says why in place of the picture.
 */
export function ReportScreen(): ReactNode {
  const { fromCloud } = useConnection()
  const frontPage = useFrontPageRoom()
  // The window it opens on: the address's, when it names one — Home's Sunday
  // card opens the week (`P06`) — and otherwise the month.
  const { range: asked } = useLocalSearchParams<{ range?: string }>()
  const [range, setRange] = useState<WrappedRange>(() => (isStatsPeriod(asked) ? asked : 'month'))
  const [seenAsked, setSeenAsked] = useState(asked)
  if (seenAsked !== asked) {
    setSeenAsked(asked)
    if (isStatsPeriod(asked)) setRange(asked)
  }
  // Null until a look is picked, so the default follows the width it is drawn at.
  const [chosen, setChosen] = useState<LookId | null>(null)
  const frame: FrameState = {
    range,
    onRange: setRange,
    look: lookToDraw(chosen, frontPage),
    onLook: setChosen,
  }
  return fromCloud ? <CloudReport {...frame} /> : <Report via={undefined} {...frame} />
}

/**
 * Whether the page column has room for the landscape front page: a computer's
 * column of 900 or more. Narrower — 820 to 1123, or Up next open on a laptop —
 * it was drawn at half size, its small print about 6.5 px, so the portrait
 * looks a phone has are offered instead (P9 A).
 */
function useFrontPageRoom(): boolean {
  return useContentWidthValue(page => page !== null && page >= COLUMN_WIDTH.reportFrontPage)
}

interface FrameState {
  range: WrappedRange
  onRange: (range: WrappedRange) => void
  look: LookId
  onLook: (look: LookId) => void
}

function CloudReport(frame: FrameState): ReactNode {
  const reach = useServerDirect()
  if (reach.state === 'reachable') return <Report via={reach.connection} {...frame} />
  return (
    <ReportFrame {...frame} topArt={null} share={null}>
      <ServerAway reach={reach} need="stats" testID="report-server" />
    </ReportFrame>
  )
}

function Report({ via, ...frame }: FrameState & { via: ServerConnection | undefined }): ReactNode {
  const { theme } = useUnistyles()
  const accent = useAccent()
  const backTo = useBackTo()
  const { wide } = useLayoutFlags()
  const { data: wrapped, isLoading } = useWrappedFor(via, frame.range)
  // The day by day the calendar, the receipt's bars and the front page's grid need.
  const { data: stats } = useStatsFor(via, statsRangeFor(frame.range))
  // The report names songs the way whichever library answered numbers them;
  // this is the same song as this device knows it (statsSource.ts).
  const songFor = useStatsSongs(via)
  const artFor = useArt()
  const backdropFor = useArt(ROW_COVER_SIZE)
  const { data: library } = useLibrary()
  const [sharing, setSharing] = useState(false)
  const [shareError, setShareError] = useState<{
    look: LookId
    range: WrappedRange
    text: string
  } | null>(null)
  const currentShareError =
    shareError?.look === frame.look && shareError.range === frame.range ? shareError.text : null

  const art = useCallback(
    (songId: number): string | null | undefined => {
      const song = songFor(songId)
      return song ? artFor(song) : null
    },
    [artFor, songFor],
  )
  const hues = useMemo(
    () => new Map((library?.tags ?? []).map(tag => [tag.name, tag.hue])),
    [library?.tags],
  )
  const tagHue = useCallback((name: string) => hues.get(name), [hues])

  const top = wrapped?.topSongs[0]
  /*
   * The page behind the card is this cover blurred to nothing, so it is asked
   * for small: `blurRadius` on iOS blurs the decoded image, and blurring the
   * full 640 is the most expensive thing on the page for a wash no one can
   * make out. The card itself uses `art`, which is sharp.
   */
  const topSong = top ? songFor(top.songId) : null
  const topArt = topSong ? backdropFor(topSong) : null

  /*
   * The saved image is the look on screen, photographed where it is drawn
   * (ports/saveLook): the Words page saves as the Words page.
   */
  const page = useRef<View>(null)
  const share = async (): Promise<void> => {
    if (!wrapped) return
    setSharing(true)
    setShareError(null)
    try {
      await saveLook(page.current, shareFileName(wrapped), LOOK_VIEWS[frame.look].size.width * 2)
    } catch (error) {
      setShareError({
        look: frame.look,
        range: frame.range,
        text: failureText('Couldn’t save the image', error),
      })
    } finally {
      setSharing(false)
    }
  }

  const canShare = canSaveLook && !!wrapped && wrapped.totals.plays > 0
  const shareLabel = sharing ? 'Making the image…' : 'Save as image'
  const shareControl = !canSaveLook ? null : wide ? (
    <Button
      label={shareLabel}
      icon={<Download color={theme.colors.textPrimary} />}
      busy={sharing}
      disabled={!canShare}
      onPress={() => void share()}
      testID="report-share"
    />
  ) : (
    <IconButton
      label={shareLabel}
      filled
      disabled={!canShare || sharing}
      onPress={() => void share()}
      testID="report-share"
    >
      {sharing ? <Spinner /> : <Download size={iconSize.medium} color={theme.colors.textPrimary} />}
    </IconButton>
  )

  const shell = (children: ReactNode): ReactNode => (
    <ReportFrame {...frame} topArt={topArt} share={shareControl}>
      {children}
    </ReportFrame>
  )

  if (isLoading && !wrapped) return shell(<PageLoading line="Working it out…" />)

  if (!wrapped) {
    return shell(<EmptyState title="The report needs your library" line={SHOWS_WHEN_REACHABLE} />)
  }

  if (wrapped.totals.plays === 0) {
    return shell(
      <EmptyState title={emptyTitle(frame.range)} line={emptyHint(frame.range)}>
        {longerRanges(frame.range).map(option => (
          <Button key={option} label={tryLabel(option)} onPress={() => frame.onRange(option)} />
        ))}
        <Button
          label="Go to the library"
          icon={<Play color={theme.colors.textPrimary} />}
          onPress={() => backTo('/library')}
        />
      </EmptyState>,
    )
  }

  return shell(
    <>
      {currentShareError ? <NoticeCard tone="error">{currentShareError}</NoticeCard> : null}
      <LookStage
        pageRef={page}
        look={frame.look}
        input={{ wrapped, daily: stats?.daily ?? [] }}
        hue={accent.hue}
        art={art}
        tagHue={tagHue}
      />
      <WrittenReport range={frame.range} />
    </>,
  )
}

/**
 * The page around the picture. A phone draws `P33`: back, the window and the
 * share in a row over the number one's blurred cover, with the looks above the
 * picture. A computer draws `C16`: the looks along the top, the window, Save
 * as image and the way back to Stats beside them.
 */
function ReportFrame({
  range,
  onRange,
  look,
  onLook,
  topArt,
  share,
  children,
}: FrameState & {
  topArt: string | null | undefined
  share: ReactNode
  children: ReactNode
}): ReactNode {
  const { theme } = useUnistyles()
  const { wide } = useLayoutFlags()
  const frontPage = useFrontPageRoom()
  const accent = useAccent()
  const picker = (
    <LookPicker
      looks={looksFor(frontPage)}
      value={look}
      onChange={onLook}
      hue={accent.hue}
      topArt={topArt}
    />
  )

  if (wide) {
    return (
      <SafeAreaView style={styles.screen} edges={['top']}>
        <ScrollView contentContainerStyle={styles.contentWide} testID="report-screen">
          {/* Back to wherever the Report was opened from (J1): Stats, or Home's
              week; above the bar, where every page's way back is. */}
          <BackButton to="/stats" testID="report-back" />
          <View style={styles.bar}>
            {picker}
            <View style={styles.barEnd}>
              <Segmented
                value={range}
                onChange={onRange}
                label="Time range"
                options={STATS_PERIODS.map(option => ({
                  value: option,
                  label: periodLabel(option),
                }))}
              />
              {share}
            </View>
          </View>
          {children}
        </ScrollView>
      </SafeAreaView>
    )
  }

  return (
    <View style={styles.screen}>
      {/* The number one's cover, blurred into light behind the page (`P33`). */}
      {topArt ? (
        <View style={styles.backdrop} pointerEvents="none">
          <Image
            source={{ uri: topArt }}
            style={styles.backdropArt}
            blurRadius={50}
            resizeMode="cover"
          />
          <View
            style={[styles.backdrop, { backgroundColor: withAlpha(theme.colors.surface0, 0.5) }]}
          />
        </View>
      ) : null}
      <SafeAreaView style={styles.fill} edges={['top']}>
        <ScrollView contentContainerStyle={styles.contentNarrow} testID="report-screen">
          <View style={styles.header}>
            <BackButton to="/stats" testID="report-back" />
            <View style={styles.headerEnd}>
              <Select
                value={range}
                onChange={onRange}
                label="Time range"
                size="small"
                options={STATS_PERIODS.map(option => ({
                  value: option,
                  label: periodLabel(option),
                }))}
              />
              {share}
            </View>
          </View>
          {/* The looks first, as a computer has them (`C16`): what the page can
              be is a choice made before reading it, not after. */}
          {picker}
          {children}
          <ChromeSpacer />
        </ScrollView>
      </SafeAreaView>
    </View>
  )
}

/**
 * The chosen look, as large as the page allows: the whole width on a phone, a
 * portrait look at about its board's size on a computer, the front page as wide
 * as the page up to a broadsheet's width.
 */
function LookStage({
  pageRef,
  look,
  input,
  hue,
  art,
  tagHue,
}: {
  /** The drawn page, for saving it as an image. */
  pageRef: RefObject<View | null>
  look: LookId
  input: LookInput
  hue: number
  art: (songId: number) => string | null | undefined
  tagHue: (tag: string) => number | undefined
}): ReactNode {
  const { wide } = useLayoutFlags()
  const [room, setRoom] = useState(0)
  const view = LOOK_VIEWS[look]
  const cap = look === 'front' ? FRONT_PAGE_MAX : wide ? PORTRAIT_ON_COMPUTER : room
  const display = Math.min(room, cap)
  const scale = display / view.size.width
  const corner = { borderRadius: view.corner * scale }
  const { Look } = view
  return (
    <View style={styles.stage} onLayout={event => setRoom(event.nativeEvent.layout.width)}>
      {display > 0 ? (
        <View
          style={[styles.object, corner]}
          testID={`report-page-${look}`}
          accessibilityLabel={`${LOOK_LABELS[look]}: ${input.wrapped.personality.line || 'your listening'}`}
        >
          <View ref={pageRef} collapsable={false} style={[styles.clip, corner]}>
            <Scaled width={view.size.width} height={view.size.height} display={display}>
              <Look input={input} hue={hue} art={art} tagHue={tagHue} />
            </Scaled>
          </View>
        </View>
      ) : null}
    </View>
  )
}

/**
 * The looks, each a small swatch of its own paper with its name under it: tall
 * on a phone (`P33`), wide on a computer (`C16`). Each is sketched in its own
 * inks (`LookSketch`), because two of them are printed on the light theme's
 * own cream. The chosen one is ringed.
 */
function LookPicker({
  looks,
  value,
  onChange,
  hue,
  topArt,
}: {
  looks: readonly LookId[]
  value: LookId
  onChange: (look: LookId) => void
  hue: number
  topArt: string | null | undefined
}): ReactNode {
  const { wide } = useLayoutFlags()
  return (
    <View style={[styles.picker, !wide && styles.pickerNarrow]} role="group" aria-label="Look">
      {looks.map(id => {
        const active = id === value
        return (
          <Press
            feedback="dim"
            key={id}
            onPress={() => onChange(id)}
            accessibilityRole="button"
            accessibilityLabel={LOOK_LABELS[id]}
            accessibilityState={{ selected: active }}
            aria-pressed={active}
            testID={`report-look-${id}`}
            style={styles.pick}
          >
            <View
              style={[
                styles.swatch,
                wide ? styles.swatchWide : styles.swatchNarrow,
                { backgroundColor: swatchOf(id, hue) },
                active && styles.swatchActive,
              ]}
            >
              {/* The wall is its covers: its swatch is the number one's. */}
              {id === 'wall' && topArt ? (
                <Image source={{ uri: topArt }} style={styles.swatchArt} resizeMode="cover" />
              ) : (
                <LookSketch look={id} hue={hue} wide={wide} />
              )}
            </View>
            <Text style={[styles.pickLabel, active && styles.pickLabelActive]}>
              {LOOK_LABELS[id]}
            </Text>
          </Press>
        )
      })}
    </View>
  )
}

/**
 * A look's swatch is its paper, except two: the calendar's, which `P33` draws a
 * shade darker than Paper's so the two are told apart, and the wall's, which is
 * its number one's cover and, until there is one, a tone off the dark ground
 * that would otherwise vanish into the page.
 */
function swatchOf(look: LookId, hue: number): string {
  if (look === 'calendar') return lookInk(look, hue).well
  if (look === 'wall') return lookInk(look, hue).tone
  return lookInk(look, hue).ground
}

const styles = StyleSheet.create(theme => ({
  screen: { flex: 1, backgroundColor: theme.colors.surface0 },
  fill: { flex: 1 },
  backdrop: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, overflow: 'hidden' },
  backdropArt: {
    position: 'absolute',
    top: -60,
    left: -60,
    right: -60,
    bottom: -60,
    opacity: 0.8,
  },
  contentWide: { ...pageFrame(true), paddingBottom: 48, gap: 20 },
  contentNarrow: { ...pageFrame(false), paddingBottom: 28, gap: space.lg },
  bar: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'flex-end',
    justifyContent: 'space-between',
    gap: space.lg,
  },
  barEnd: { flexDirection: 'row', alignItems: 'center', gap: space.snug },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 44,
  },
  headerEnd: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
  stage: { width: '100%', alignItems: 'center' },
  // The picture floats over the page: the one shadow here.
  object: floating(theme.colors),
  clip: { overflow: 'hidden' },
  picker: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: space.roomy },
  pickerNarrow: { justifyContent: 'center', paddingTop: space.xs },
  pick: { alignItems: 'center', gap: 5 },
  // Lifted off the page like the paper it is; firmer than a card's, which
  // white on cream needs at this size. The dark theme's card shadow is none.
  swatch: {
    overflow: 'hidden',
    boxShadow: `0 1px 2px ${theme.colors.floatShadow}, 0 4px 10px ${theme.colors.cardShadow}`,
  },
  swatchNarrow: { width: 44, height: 58, borderRadius: 9 },
  swatchWide: { width: 64, height: 44, borderRadius: 8 },
  // A ring, not an edge: the ground, then the ink, around the chosen swatch.
  swatchActive: {
    boxShadow: `0 0 0 2px ${theme.colors.surface0}, 0 0 0 3.5px ${theme.colors.textPrimary}`,
  },
  swatchArt: { width: '100%', height: '100%' },
  pickLabel: { fontSize: type.tiny, fontWeight: '600', color: theme.colors.textSecondary },
  pickLabelActive: { color: theme.colors.textPrimary },
}))
