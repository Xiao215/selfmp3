import { useCallback, useMemo, useState } from 'react'
import type { ReactElement, ReactNode, RefObject } from 'react'
import { Text, View } from 'react-native'
import { StyleSheet } from 'react-native-unistyles'
import { useRouter } from 'expo-router'
import type { Song } from '@selfmp3/shared'
import { space, tagColors, type, useLibrary } from '@selfmp3/client'
import { useArt } from '../../offline/useArt'
import { usePlayerCommands } from '../../player/PlayerProvider'
import { useLayoutFlags } from '../../shell/useLayout'
import { Button } from '../../ui/components/Button'
import { usePageBack } from '../../ui/useBackTo'
import { Chip } from '../../ui/components/Chip'
import { Cover } from '../../ui/components/Cover'
import { TagDot } from '../../ui/components/TagDot'
import { ListHead, ListHeadName, listHeadText } from '../../ui/components/ListHead'
import { ListMusic, Plus, User } from '../../ui/components/Icons'
import { MoreMenu, type MenuItem } from '../../ui/components/MoreMenu'
import { PlayShuffle } from '../../ui/components/PlayShuffle'
import { useListActions } from '../../ui/components/useListActions'
import { BackButton } from '../../ui/components/BackButton'
import { SongList } from '../../ui/components/SongList'
import { EmptyState } from '../../ui/components/EmptyState'
import { sortLabel } from '../../ui/components/listScrollbar.model'
import { useSongRows } from '../../ui/components/useSongRows'
import { useListSelectionBar } from '../../ui/components/useListSelectionBar'
import { useSongColor } from '../../ui/useSongColor'
import { useSelection, type Selection } from '../../selection/useSelection'
import { useHeroGrow } from '../../ui/useHeroGrow'
import {
  combinedLink,
  combinedName,
  placesSource,
  type ListSource,
  type TagMatch,
} from '../lists/lists.model'
import { Segmented } from '../../ui/components/Segmented'
import { useKeepPlaces } from './useKeepPlaces'
import { PlaylistCover } from '../playlists/PlaylistCover'
import { AddSheet } from './AddSheet'
import { useArtistPicture } from './useArtistPicture'
import {
  albumsOf,
  artistSummary,
  currentPlaces,
  placeKey,
  placeName,
  placeSongs,
  placeSummary,
  togglePlace,
  type Place,
} from './tag.model'
import { rowTitle } from '../../ui/surfaces'
import { useShownScheme } from '../../ui/theme/unistyles'
import { Fold } from '../../ui/components/Fold'

/**
 * A place's page (docs/ui-mock `P08`, `P10`, `C06`): a tag, an artist, or
 * several of them together.
 *
 * A tag's page is always that one tag (docs/features/lists.md, B1): lit by
 * its covers, with Play, Shuffle and Mix in…. Combining never changes
 * the page under you: the tags and artists picked open as a page of their own
 * on top of it (`/combined`), where chips say what is on and every one
 * **adds** its songs, and Back comes back to the tag. Rows carry no tag chips
 * here: inside a place, the place is the tag.
 *
 * A place has no order of its own — its songs read newest first, as Library
 * opens — so holding a row selects it, as it does in the library, and the
 * selection bar acts on what is ticked. Nothing here is saved: what is played
 * from it is Up next, and Up next's Save keeps it (docs/features/lists.md).
 *
 * An artist's page is the same page with its name alone where a tag has its
 * dot, and its songs by album.
 */
export function PlacePage({
  places,
  menuItems = [],
  menuAnchor,
  notice,
  onChange,
  match = 'any',
  onMatch,
}: {
  /** One tag or artist; or, on `/combined`, the several put together. */
  places: readonly Place[]
  /** A card under the head, before the songs: an artist's "Same artist as…?". */
  notice?: ReactNode
  /** What this kind of place offers in its ⋯, after what every list offers. */
  menuItems?: readonly MenuItem[]
  /** The ⋯'s box, for a window of the place's own to hang from (a tag's editor). */
  menuAnchor?: RefObject<View | null>
  /**
   * Given on a combination's own page: its chips can be taken off and added
   * to there. Without it the page is one place, and combining opens a new one.
   */
  onChange?: (places: readonly Place[]) => void
  /** On a combination's page: songs any of them holds, or every one of them (C1). */
  match?: TagMatch
  /** Given with `onChange`: the Any / All switch in the head. */
  onMatch?: (match: TagMatch) => void
}): ReactNode {
  const router = useRouter()
  const { wide } = useLayoutFlags()
  const player = usePlayerCommands()
  const artFor = useArt()
  const { data: library } = useLibrary()
  // What was picked, read against the library now: a tag renamed or
  // recoloured from the ⋯ or the sidebar shows its new name at once.
  const chosen = useMemo(
    () => (library ? currentPlaces(places, library.tags) : places),
    [places, library],
  )
  const place = chosen[0] ?? places[0]!
  const combining = onChange !== undefined
  const [adding, setAdding] = useState(false)

  const only = !combining && chosen.length === 1 ? chosen[0] : undefined
  const artistAlone = only?.kind === 'artist'
  const albums = useMemo(() => {
    if (!artistAlone) return null
    return albumsOf(placeSongs(chosen, library?.songs ?? [], match))
  }, [artistAlone, chosen, library, match])
  // An artist alone reads by album; a mix reads newest first, as Library does.
  const songs = useMemo(
    () =>
      albums
        ? albums.flatMap(group => group.songs)
        : placeSongs(chosen, library?.songs ?? [], match),
    [albums, chosen, library, match],
  )
  const ids = useMemo(() => songs.map(song => song.id), [songs])
  const selection = useSelection(ids)
  const lead = useMemo(() => songs.find(song => song.hasArt) ?? songs[0] ?? null, [songs])
  const leadArt = lead ? artFor(lead) : null
  const light = useSongColor(lead, leadArt)
  // An artist alone is lit by their own picture where the server has one,
  // and by a song's cover — as every place is — until then.
  const backdrop =
    useArtistPicture(only?.kind === 'artist' ? only.artist.name : null)?.banner ?? null

  const title = combinedName(chosen.map(placeName), match) || placeName(place)
  const summary = artistAlone ? artistSummary(songs) : placeSummary(songs)
  // What Up next is called when this plays.
  const source = useMemo(() => placesSource(chosen, match), [chosen, match])
  // A combination is kept as a playlist from its ⋯, without playing it first (C1).
  const kept = useKeepPlaces(chosen, match, ids)
  const keepItem: MenuItem[] = combining
    ? [
        {
          key: 'keep',
          label: kept.keeping ? 'Keeping…' : 'Keep as playlist',
          icon: <ListMusic tone="textSecondary" />,
          disabled: kept.keeping || (ids.length === 0 && chosen.some(p => p.kind === 'artist')),
          apart: true,
          testID: 'place-keep',
          onPress: kept.keep,
        },
      ]
    : []
  // A tag alone wears its own colour at the head, as its tile on Home does
  // (G1, 2026-10-25): a deep fill in the dark, the pale tile on Paper.
  const scheme = useShownScheme()
  const tagLight = only?.kind === 'tag' ? tagColors(only.tag.hue, scheme).tile : null
  /** Combining from one place: the pick opens as a page of its own, over this one. */
  const combine = (picked: readonly Place[]): void => {
    setAdding(false)
    if (combining) {
      if (picked.length > 0) onChange(picked)
      return
    }
    const together = placesSource(picked)
    if (picked.length < 2 || together?.kind !== 'combined') return
    const link = combinedLink(together)
    router.push({ pathname: '/combined', params: { ...link.params } })
  }
  // The head grows out of the tile that opened it (`useHeroGrow`).
  const hero = useHeroGrow(wide)
  const heroRef = hero.heroRef
  const listActions = useListActions(ids, {
    heroRef,
    selection,
    shareAs: title,
    togetherAs: title,
  })
  const backShown = usePageBack('/').shown

  const listHead = (
    <ListHead
      wide={wide}
      light={tagLight ?? light.color}
      lightFull={tagLight !== null}
      art={artistAlone ? (backdrop ?? leadArt) : null}
      // Their banner opens out when pressed; a song's cover standing in does not.
      opensArt={artistAlone && backdrop !== null}
      topBar={
        <>
          {/* None on a computer for a place the sidebar opened (J1). */}
          {backShown ? <BackButton to="/" /> : <View />}
          <MoreMenu
            name={title}
            items={[...listActions, ...keepItem, ...menuItems]}
            title={title}
            anchorRef={menuAnchor}
            testID="place-more"
            menuTestID="place-menu"
          />
        </>
      }
      heroRef={heroRef}
      heroStyle={hero.heroStyle}
      onHeroLayout={hero.onHeroLayout}
      cover={artistAlone ? null : <PlaylistCover songIds={ids} size={wide ? 176 : 196} />}
      titles={
        <>
          {/* No TAG or ARTIST over the name: the page says what it is. A tag
              keeps its dot beside its name. */}
          <View style={listHeadText.nameRow}>
            {only?.kind === 'tag' ? <TagDot hue={only.tag.hue} size={wide ? 14 : 10} /> : null}
            <View style={listHeadText.nameShrink}>
              <ListHeadName name={title} testID="place-name" />
            </View>
          </View>
          <Text style={listHeadText.summary}>{summary}</Text>
          {/* Folds in as a second place is added, and away as it goes. */}
          <Fold open={combining}>
            {onMatch ? (
              // One switch, never a third chip state: any of them, or songs that are all of them.
              <Segmented
                label="Songs with"
                size="small"
                value={match}
                onChange={onMatch}
                options={MATCH_OPTIONS}
                style={styles.match}
              />
            ) : null}
            <Chips
              chosen={chosen}
              onRemove={entry => onChange?.(togglePlace(chosen, entry))}
              onAdd={() => setAdding(true)}
            />
          </Fold>
        </>
      }
      actions={
        <>
          <PlayShuffle
            name={title}
            songIds={ids}
            heroRef={heroRef}
            onPlay={() => player.playFrom(ids, 0, { source, whole: true })}
            onShuffle={() => player.playShuffled(ids, source)}
            testPrefix="place"
          />
          {combining ? null : (
            <Button
              testID="place-combine"
              label="Mix in…"
              accessibilityLabel={`Combine ${title} with another tag or artist`}
              icon={<Plus tone="textPrimary" />}
              onPress={() => setAdding(true)}
            />
          )}
        </>
      }
    />
  )

  const head = notice ? (
    <>
      {listHead}
      <View style={[styles.notice, wide && styles.noticeWide]}>{notice}</View>
    </>
  ) : (
    listHead
  )

  return (
    <View style={styles.screen}>
      <PlaceSongs
        songs={songs}
        albums={albums}
        selection={selection}
        source={source}
        byAlbum={artistAlone}
        head={head}
        label={`${title} songs`}
        scope={
          artistAlone ? 'by this artist' : only?.kind === 'tag' ? 'in this tag' : 'on this page'
        }
        // A tag no song has yet: a page with nothing under its head but "0
        // songs" said nothing of how one gets there.
        empty={
          only?.kind === 'tag' ? (
            <EmptyState
              compact
              testID="place-empty"
              title="No songs in this tag yet"
              line="Add some with Tag songs… in the ⋯ above."
            />
          ) : null
        }
      />
      <AddSheet
        open={adding}
        chosen={chosen}
        match={combining ? match : 'any'}
        onClose={() => setAdding(false)}
        onShow={combine}
      />
    </View>
  )
}

/** What is on, as chips, any of which can be taken off while another stays; then Add. */
function Chips({
  chosen,
  onRemove,
  onAdd,
}: {
  chosen: readonly Place[]
  onRemove: (place: Place) => void
  onAdd: () => void
}): ReactNode {
  return (
    <View style={styles.chips}>
      {chosen.map(entry => (
        <Chip
          key={placeKey(entry)}
          label={placeName(entry)}
          hue={entry.kind === 'tag' ? entry.tag.hue : undefined}
          icon={entry.kind === 'artist' ? <User tone="onPrimary" /> : undefined}
          selected
          compact
          onPress={() => undefined}
          onRemove={chosen.length > 1 ? () => onRemove(entry) : undefined}
        />
      ))}
      <Chip
        testID="place-add"
        label="Add a tag or artist"
        icon={<Text style={styles.plus}>+</Text>}
        selected={false}
        dashed
        compact
        onPress={onAdd}
      />
    </View>
  )
}

/**
 * The songs, in a list that only draws what is on screen. On an artist's
 * page each album starts with its own small heading.
 *
 * Selecting is the library's: hold a row (or Cmd/Shift-click it, or tick its
 * box on a computer) and the selection bar comes up — a lane above the list
 * on a computer, floating at the foot on a phone.
 */
export function PlaceSongs({
  songs,
  albums = null,
  selection,
  source,
  byAlbum,
  head,
  label,
  scope,
  empty,
}: {
  songs: readonly Song[]
  /** Pre-grouped albums when `byAlbum` is set, carrying each album's computed year. */
  albums?: ReturnType<typeof albumsOf> | null
  /** The page's selection, which its ⋯ can start. */
  selection: Selection
  /** What Up next is called when a row plays the list, as the head's Play names it. */
  source: ListSource | null
  byAlbum: boolean
  head: ReactElement
  label: string
  /** What "all" means on this page, for the selection bar. */
  scope: string
  /** What stands under the head with no songs. */
  empty: ReactElement | null
}): ReactNode {
  const player = usePlayerCommands()
  const artFor = useArt()
  const { wide } = useLayoutFlags()
  const ids = useMemo(() => songs.map(song => song.id), [songs])
  const groups = useMemo(() => {
    if (!byAlbum) return null
    const list = albums ?? albumsOf(songs)
    return new Map(list.map(group => [group.album, group]))
  }, [byAlbum, albums, songs])
  // Newest first, or an artist's albums one after another: the scrollbar's bubble says which.
  const scrollLabel = useMemo(() => sortLabel(byAlbum ? 'album' : 'addedAt'), [byAlbum])
  // Always mounted, told when to show, so it rises and sinks rather than appearing.
  const bar = useListSelectionBar({ songs, selection, scope, wide })
  // A row plays the place from itself, named as the head's Play names it.
  const rows = useSongRows({
    songs,
    selection,
    onPlay: index => player.playFrom(ids, index, { source }),
    testPrefix: 'place-song',
    // Under an album's heading a row's album would only repeat it (P12 A).
    withAlbum: !byAlbum,
    apart: byAlbum ? newAlbum : undefined,
  })
  const { renderSong: renderRow } = rows

  const renderSong = useCallback(
    ({ item, index }: { item: Song; index: number }) => {
      const row = renderRow({ item, index })
      const previous = index > 0 ? songs[index - 1] : undefined
      if (!byAlbum || (previous && !newAlbum(previous, item))) return row
      const album = item.album.trim()
      const group = groups?.get(album)
      const coverSong = group?.songs.find(candidate => candidate.hasArt) ?? item
      return (
        <View>
          <AlbumHeading
            album={album}
            year={group ? group.year : item.year}
            fallbackTitle={item.title}
            artUri={artFor(coverSong)}
            wide={wide}
          />
          {row}
        </View>
      )
    },
    [renderRow, artFor, byAlbum, songs, groups, wide],
  )

  return (
    <View style={styles.listArea}>
      {bar.beforeList}
      <SongList
        songs={songs}
        label={label}
        renderSong={renderSong}
        listRef={rows.listRef}
        header={head}
        pinned={bar.pinned}
        scrollLabel={scrollLabel}
        contentContainerStyle={bar.listPadding}
        empty={empty}
      />
      {rows.menu}
    </View>
  )
}

function AlbumHeading({
  album,
  year,
  fallbackTitle,
  artUri,
  wide,
}: {
  album: string
  year: number | null
  fallbackTitle: string
  artUri: string | null | undefined
  wide: boolean
}): ReactNode {
  return (
    <View style={[styles.album, wide && styles.albumWide]}>
      <Cover uri={artUri} title={album || fallbackTitle} size={28} />
      <Text style={styles.albumName} numberOfLines={1}>
        {album || 'Other songs'}
      </Text>
      {album && year ? <Text style={styles.albumYear}>{year}</Text> : null}
    </View>
  )
}

/** Any of the tags, or all of them: the Combined page's one switch. */
const MATCH_OPTIONS: readonly { value: TagMatch; label: string }[] = [
  { value: 'any', label: 'Any' },
  { value: 'all', label: 'All' },
]

const styles = StyleSheet.create(theme => ({
  screen: { flex: 1, backgroundColor: theme.colors.surface0 },
  match: { alignSelf: 'flex-start', marginTop: space.tight },
  listArea: { flex: 1, minHeight: 0 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, paddingTop: space.tight },
  plus: { color: theme.colors.textSecondary, fontSize: type.sub },
  album: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: space.snug,
    paddingHorizontal: space.gutter,
    paddingTop: space.roomy,
    paddingBottom: space.tight,
  },
  // A computer's page edge, where the title above starts.
  albumWide: { paddingHorizontal: space.gutterWide },
  albumName: {
    ...rowTitle(theme.colors),
    flexShrink: 1,
  },
  albumYear: { color: theme.colors.textMuted, fontSize: type.sub },
  notice: { paddingHorizontal: space.gutter, paddingTop: space.md },
  noticeWide: { paddingHorizontal: space.gutterWide },
}))

/** A new album starts between these two rows, under its own heading. */
function newAlbum(above: Song, below: Song): boolean {
  return above.album.trim() !== below.album.trim()
}
