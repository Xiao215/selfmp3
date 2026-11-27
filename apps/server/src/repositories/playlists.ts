import {
  SmartRulesSchema,
  followsTheClock,
  inKeptOrder,
  insertedAt,
  livePlaylistSongs,
  playlistRules,
  reordered,
  toCloudRules,
  type PlaylistRules,
  type CreatePlaylist,
  type Playlist,
  type RuleSong,
  type SmartRules,
  type UpdatePlaylist,
} from '@selfmp3/shared'
import { z } from 'zod'
import type { Db } from '../db/index.js'
import { readStored, type PlaylistRow } from '../db/rows.js'
import { libraryChanges } from './libraryChanges.js'

/** A kept playlist that went with its last songs (`playlistEmptied`), kept aside to come back. */
export interface EmptiedPlaylist {
  readonly uid: string
  /** The id it had here, to come back under; null for one a snapshot kept aside. */
  readonly id: number | null
  readonly name: string
  readonly description: string
  readonly pinned: boolean
  readonly createdAt: string
  readonly updatedAt: string
  /** Its field stamps and its songs' stamps, as `CloudPlaylist` has them. */
  readonly stamps: Readonly<Record<string, string>>
  readonly songStamps: Readonly<Record<string, string>>
}

interface EmptiedPlaylistRow {
  uid: string
  id: number | null
  name: string
  description: string
  pinned: number
  created_at: string
  updated_at: string
  stamps: string
  song_stamps: string
}

/** A playlist's field stamps, or its songs', as its row keeps them. */
const StoredStampsSchema = z.record(z.string(), z.string())

function emptiedPlaylist(row: EmptiedPlaylistRow): EmptiedPlaylist {
  return {
    uid: row.uid,
    id: row.id,
    name: row.name,
    description: row.description,
    pinned: row.pinned === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    stamps: readStored(StoredStampsSchema, row.stamps) ?? {},
    songStamps: readStored(StoredStampsSchema, row.song_stamps) ?? {},
  }
}

/** A song as a live playlist's rules read it, straight from the database. */
interface RuleSongRow {
  id: number
  uid: string
  title: string
  artist: string
  album: string
  album_artist: string
  play_count: number
  duration: number
  year: number | null
  added_at: string
  last_played_at: string | null
  loved: number
  lyrics_key: string | null
  lyrics_kind: string | null
  cover_key: string | null
  analyzed_at: string | null
  bpm: number | null
  energy: number | null
  loudness_lufs: number | null
  camelot: string | null
  tag_uids: string | null
}

/** Every song as the rules read it, and the ways back to this server's ids. */
interface RuleFacts {
  readonly songs: readonly RuleSong[]
  readonly idOf: ReadonlyMap<string, number>
  readonly durationOf: ReadonlyMap<number, number>
  readonly tagUid: ReadonlyMap<number, string>
}

/** A playlist row with its counts, as both reads of whole playlists want it. */
const PLAYLIST_SELECT = `
  SELECT p.*,
         (SELECT COUNT(*) FROM playlist_items WHERE playlist_id = p.id) AS song_count,
         (SELECT COALESCE(SUM(s.duration), 0)
            FROM playlist_items pi JOIN songs s ON s.id = pi.song_id
           WHERE pi.playlist_id = p.id) AS total_duration
  FROM playlists p
`

/**
 * Playlists, both kinds.
 *
 * A manual playlist stores an ordered list of song ids. A live playlist
 * stores a rule set and resolves to song ids on demand, so it stays correct as
 * the library changes without anyone having to refresh it — with the one
 * evaluator every device runs (shared smartRules.ts), over the same facts the
 * snapshot gives them, so a phone and this server agree on its songs.
 */
export class PlaylistRepository {
  readonly #db: Db

  readonly #all
  readonly #byId
  readonly #insert
  readonly #delete
  readonly #keptHolding
  readonly #leftEmpty
  readonly #keepAside
  readonly #emptied
  readonly #emptiedById
  readonly #allEmptied
  readonly #addEmptied
  readonly #bringBack
  readonly #restoreStamps
  readonly #forgetEmptied
  readonly #unremove
  readonly #markEmptied
  readonly #updateEmptied
  readonly #markedEmptied
  readonly #items
  readonly #maxPosition
  readonly #insertItem
  readonly #removeItem
  readonly #clearItems
  readonly #placesOfSong
  readonly #hasItem
  readonly #takePlace
  readonly #insertSynced
  readonly #setUpdatedAt
  readonly #makeManual
  readonly #markPlayed
  readonly #touch
  readonly #kinds
  readonly #ruleSongs
  readonly #tagUids
  readonly #changes: () => string
  #factsCache: { key: string; facts: RuleFacts } | null = null

  constructor(db: Db) {
    this.#db = db

    this.#all = db.prepare<[], PlaylistRow>(
      `${PLAYLIST_SELECT} ORDER BY p.pinned DESC, p.name COLLATE NOCASE`,
    )
    this.#byId = db.prepare<[number], PlaylistRow>(`${PLAYLIST_SELECT} WHERE p.id = ?`)

    this.#insert = db.prepare(`
      INSERT INTO playlists (name, description, kind, rules)
      VALUES (@name, @description, @kind, @rules)
    `)

    this.#delete = db.prepare('DELETE FROM playlists WHERE id = ?')
    this.#keptHolding = db.prepare<[number], { id: number }>(`
      SELECT i.playlist_id AS id
        FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
       WHERE i.song_id = ? AND p.kind = 'manual'
    `)
    // Migration 58's rule, one playlist at a time.
    this.#leftEmpty = db.prepare<[number], { id: number }>(`
      SELECT id FROM playlists
       WHERE id = ? AND kind = 'manual'
         AND NOT EXISTS (SELECT 1 FROM playlist_items i WHERE i.playlist_id = playlists.id)
         AND NOT EXISTS (
               SELECT 1 FROM import_jobs j
                WHERE j.playlist_id = playlists.id AND j.status IN ('queued', 'running', 'error')
             )
    `)
    // Its stamps with it, before the row's deletion takes them.
    this.#keepAside = db.prepare(`
      INSERT OR REPLACE INTO emptied_playlists
        (uid, id, name, description, pinned, created_at, updated_at, last_played_at, stamps, song_stamps)
      SELECT p.uid, p.id, p.name, p.description, p.pinned, p.created_at, p.updated_at, p.last_played_at,
             (SELECT json_group_object(field, hlc) FROM sync_stamps
               WHERE kind = 'playlist' AND uid = p.uid),
             (SELECT json_group_object(field, hlc) FROM sync_stamps
               WHERE kind = 'playlistSong' AND uid = p.uid)
        FROM playlists p WHERE p.id = ?
    `)
    this.#emptied = db.prepare<[string], EmptiedPlaylistRow>(
      'SELECT * FROM emptied_playlists WHERE uid = ?',
    )
    this.#emptiedById = db.prepare<[number], EmptiedPlaylistRow>(
      'SELECT * FROM emptied_playlists WHERE id = ?',
    )
    this.#allEmptied = db.prepare<[], EmptiedPlaylistRow>(
      'SELECT * FROM emptied_playlists ORDER BY uid',
    )
    this.#addEmptied = db.prepare(`
      INSERT INTO emptied_playlists
        (uid, name, description, pinned, created_at, updated_at, stamps, song_stamps)
      VALUES (@uid, @name, @description, @pinned, @createdAt, @updatedAt, @stamps, @songStamps)
      ON CONFLICT (uid) DO NOTHING
    `)
    this.#bringBack = db.prepare(`
      INSERT INTO playlists
        (id, uid, name, description, kind, rules, pinned, created_at, updated_at, last_played_at)
      SELECT id, uid, name, description, 'manual', NULL, pinned, created_at, updated_at, last_played_at
        FROM emptied_playlists WHERE uid = ?
    `)
    this.#restoreStamps = db.prepare<[string, string, string]>(
      'INSERT OR REPLACE INTO sync_stamps (kind, uid, field, hlc) SELECT ?, ?, key, value FROM json_each(?)',
    )
    this.#forgetEmptied = db.prepare('DELETE FROM emptied_playlists WHERE uid = ?')
    this.#unremove = db.prepare('DELETE FROM removed_playlists WHERE uid = ?')
    // The latest of two, as `hlcWins` has it: stamps sort as they compare.
    this.#markEmptied = db.prepare<[string, number]>(`
      INSERT INTO sync_stamps (kind, uid, field, hlc)
      SELECT 'playlist', uid, 'emptied', ? FROM playlists WHERE id = ?
      ON CONFLICT (kind, uid, field) DO UPDATE SET hlc = max(hlc, excluded.hlc)
    `)
    this.#updateEmptied = db.prepare(`
      UPDATE emptied_playlists
         SET name = @name, description = @description, pinned = @pinned,
             updated_at = @updatedAt, stamps = @stamps, song_stamps = @songStamps
       WHERE uid = @uid
    `)
    this.#markedEmptied = db.prepare<[number], { found: number }>(`
      SELECT 1 AS found FROM sync_stamps s JOIN playlists p ON p.uid = s.uid
       WHERE p.id = ? AND s.kind = 'playlist' AND s.field = 'emptied'
    `)

    this.#items = db.prepare<[number], { song_id: number }>(`
      SELECT song_id
        FROM playlist_items
       WHERE playlist_id = ?
       ORDER BY position, rowid
    `)

    this.#maxPosition = db.prepare<[number], { max: number | null }>(
      'SELECT MAX(position) AS max FROM playlist_items WHERE playlist_id = ?',
    )

    this.#insertItem = db.prepare(`
      INSERT INTO playlist_items (playlist_id, song_id, position)
      VALUES (?, ?, ?)
      ON CONFLICT (playlist_id, song_id) DO NOTHING
    `)

    this.#removeItem = db.prepare(
      'DELETE FROM playlist_items WHERE playlist_id = ? AND song_id = ?',
    )
    this.#clearItems = db.prepare('DELETE FROM playlist_items WHERE playlist_id = ?')
    this.#placesOfSong = db.prepare<[number], { playlist_id: number; uid: string }>(
      `SELECT i.playlist_id, p.uid FROM playlist_items i JOIN playlists p ON p.id = i.playlist_id
        WHERE i.song_id = ?`,
    )
    this.#hasItem = db.prepare<[number, number], { n: number }>(
      'SELECT 1 AS n FROM playlist_items WHERE playlist_id = ? AND song_id = ?',
    )
    this.#takePlace = db.prepare(
      'UPDATE playlist_items SET song_id = ? WHERE playlist_id = ? AND song_id = ?',
    )
    this.#insertSynced = db.prepare(
      `INSERT INTO playlists (uid, name, description, kind, rules, pinned, created_at, updated_at)
       VALUES (@uid, @name, @description, @kind, @rules, @pinned, @createdAt, @createdAt)`,
    )
    this.#setUpdatedAt = db.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?')
    this.#makeManual = db.prepare(
      "UPDATE playlists SET kind = 'manual', rules = NULL, updated_at = datetime('now') WHERE id = ?",
    )
    this.#markPlayed = db.prepare(
      "UPDATE playlists SET last_played_at = datetime('now') WHERE id = ?",
    )
    this.#touch = db.prepare("UPDATE playlists SET updated_at = datetime('now') WHERE id = ?")
    this.#kinds = db.prepare<[], { id: number; kind: string; rules: string | null }>(
      'SELECT id, kind, rules FROM playlists',
    )
    this.#ruleSongs = db.prepare<[], RuleSongRow>(`
      SELECT s.id, s.uid, s.title, s.artist, s.album, s.album_artist, s.play_count,
             s.duration, s.year, s.added_at, s.last_played_at, s.loved,
             c.lyrics_key, c.lyrics_kind, c.cover_key,
             f.analyzed_at, f.bpm, f.energy, f.loudness_lufs, f.camelot,
             (SELECT GROUP_CONCAT(t.uid) FROM song_tags st JOIN tags t ON t.id = st.tag_id
               WHERE st.song_id = s.id) AS tag_uids
        FROM songs s
        LEFT JOIN cloud_songs c ON c.song_id = s.id
        LEFT JOIN song_audio_features f ON f.song_id = s.id
    `)
    this.#tagUids = db.prepare<[], { id: number; uid: string }>('SELECT id, uid FROM tags')
    this.#changes = libraryChanges(db)
  }

  /**
   * Parse stored rules defensively. A rule set written by a newer version, or
   * hand-edited in the database, must not take the whole playlist list down.
   */
  #parseRules(raw: string | null): SmartRules | null {
    return readStored(SmartRulesSchema, raw)
  }

  #toPlaylist(row: PlaylistRow): Playlist {
    // A live row whose rules will not parse reads as a manual playlist with
    // nothing in it: visible, harmless, and the one shape a live playlist
    // without rules cannot be.
    const shape = playlistRules(
      row.kind === 'live' ? 'live' : 'manual',
      row.kind === 'live' ? this.#parseRules(row.rules) : null,
    )

    // A live playlist's counts come from evaluating its rules, not from the
    // (always empty) items table.
    let songCount = row.song_count ?? 0
    let totalDuration = row.total_duration ?? 0
    if (shape.kind === 'live') {
      const stats = this.#liveStats(shape.rules)
      songCount = stats.count
      totalDuration = stats.duration
    }

    return {
      id: row.id,
      name: row.name,
      description: row.description,
      ...shape,
      songCount,
      totalDuration,
      pinned: row.pinned === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastPlayedAt: row.last_played_at ?? null,
    }
  }

  /**
   * What every rule reads of every song, read again only when the database
   * has changed since (`libraryChanges`): a library read asks each live
   * playlist in turn, and a snapshot each one again.
   */
  #facts(): RuleFacts {
    const key = this.#changes()
    if (this.#factsCache?.key === key) return this.#factsCache.facts
    const songs: RuleSong[] = []
    const idOf = new Map<string, number>()
    const durationOf = new Map<number, number>()
    for (const row of this.#ruleSongs.all()) {
      idOf.set(row.uid, row.id)
      durationOf.set(row.id, row.duration)
      songs.push({
        uid: row.uid,
        title: row.title,
        artist: row.artist,
        album: row.album,
        albumArtist: row.album_artist,
        tagUids: row.tag_uids ? row.tag_uids.split(',') : [],
        playCount: row.play_count,
        duration: row.duration,
        year: row.year,
        addedAt: row.added_at,
        lastPlayedAt: row.last_played_at,
        loved: row.loved === 1,
        // As the snapshot carries them (`buildSnapshot`): what the bucket has.
        lyrics:
          row.lyrics_key !== null && row.lyrics_kind !== null ? { key: row.lyrics_key } : null,
        cover: row.cover_key !== null ? { key: row.cover_key } : null,
        audioFeatures:
          row.analyzed_at === null
            ? null
            : {
                bpm: row.bpm,
                energy: row.energy,
                loudnessLufs: row.loudness_lufs,
                camelot: row.camelot,
              },
      })
    }
    const tagUid = new Map(this.#tagUids.all().map(row => [row.id, row.uid]))
    const facts = { songs, idOf, durationOf, tagUid }
    this.#factsCache = { key, facts }
    return facts
  }

  /** The songs a rule set matches, by id, in the rule's own order (shared `livePlaylistSongs`). */
  #matched(rules: SmartRules): number[] {
    const { songs, idOf, tagUid } = this.#facts()
    const cloudRules = toCloudRules(rules, id => tagUid.get(id) ?? null)
    return livePlaylistSongs(cloudRules, songs).flatMap(uid => idOf.get(uid) ?? [])
  }

  #liveStats(rules: SmartRules): { count: number; duration: number } {
    const { durationOf } = this.#facts()
    const matched = this.#matched(rules)
    return {
      count: matched.length,
      duration: matched.reduce((sum, id) => sum + (durationOf.get(id) ?? 0), 0),
    }
  }

  all(): Playlist[] {
    return this.#all.all().map(row => this.#toPlaylist(row))
  }

  byId(id: number): Playlist | null {
    const row = this.#byId.get(id)
    return row ? this.#toPlaylist(row) : null
  }

  /** A new playlist, with `songIds` as its first songs, made in one transaction. */
  create(input: CreatePlaylist, songIds: readonly number[] = []): Playlist {
    const id = this.#db.transaction(() => {
      const info = this.#insert.run({
        name: input.name,
        description: input.description,
        kind: input.kind,
        rules: input.rules ? JSON.stringify(input.rules) : null,
      })
      const made = Number(info.lastInsertRowid)
      if (songIds.length > 0) this.add(made, songIds)
      return made
    })()
    const created = this.byId(id)
    if (!created) throw new Error('failed to create playlist')
    return created
  }

  /** A playlist made on another device: its uid, and dated by when it was made there. */
  insertSynced(
    input: {
      uid: string
      name: string
      description: string
      pinned: boolean
      createdAt: string
    } & PlaylistRules,
  ): number {
    const info = this.#insertSynced.run({
      ...input,
      rules: input.rules ? JSON.stringify(input.rules) : null,
      pinned: input.pinned ? 1 : 0,
    })
    return Number(info.lastInsertRowid)
  }

  /**
   * For an edit from another device, dated by when it was made there rather
   * than when it arrived. The methods above date an edit "now" themselves;
   * this comes after them and says otherwise.
   */
  setUpdatedAt(id: number, updatedAt: string): void {
    this.#setUpdatedAt.run(updatedAt, id)
  }

  update(id: number, patch: UpdatePlaylist): Playlist | null {
    const assignments: string[] = []
    const values: Record<string, unknown> = { id }

    if (patch.name !== undefined) {
      assignments.push('name = @name')
      values['name'] = patch.name
    }
    if (patch.description !== undefined) {
      assignments.push('description = @description')
      values['description'] = patch.description
    }
    if (patch.rules !== undefined) {
      assignments.push('rules = @rules')
      values['rules'] = patch.rules ? JSON.stringify(patch.rules) : null
    }
    if (patch.pinned !== undefined) {
      assignments.push('pinned = @pinned')
      values['pinned'] = patch.pinned ? 1 : 0
    }

    if (assignments.length > 0) {
      this.#db
        .prepare(
          `UPDATE playlists SET ${assignments.join(', ')}, updated_at = datetime('now') WHERE id = @id`,
        )
        .run(values)
    }
    return this.byId(id)
  }

  /**
   * Stop a playlist following its tags, keeping `keep` as its songs: the ones
   * it shows right now (`songIds`), or the ones the device that stopped it
   * showed (`playlistUnfollowed`).
   *
   * The songs a live playlist shows are the answer to its rules, worked out on
   * every read and stored nowhere — so switching it off without writing them
   * down first would empty it. This writes them as the playlist's own items
   * in that order, and only then changes the kind. One transaction: a crash
   * half-way through would otherwise leave a playlist that is neither.
   */
  stopFollowing(
    playlist: { readonly id: number; readonly kind: Playlist['kind'] },
    keep: readonly number[],
  ): void {
    if (playlist.kind !== 'live') return
    this.#db.transaction(() => {
      this.#replaceItems(playlist.id, keep)
      this.#makeManual.run(playlist.id)
    })()
  }

  delete(id: number): void {
    this.#delete.run(id)
  }

  /** The kept playlists any of these songs are on: the ones taking them out may empty. */
  keptHolding(songIds: readonly number[]): number[] {
    const ids = new Set<number>()
    for (const songId of songIds) {
      for (const row of this.#keptHolding.all(songId)) ids.add(row.id)
    }
    return [...ids]
  }

  /**
   * Let go of those of these kept playlists left with no songs: one exists
   * once it has a song (migration 58). A live one stays, its rules may match
   * songs later, and so does one an import has yet to fill. Each is kept
   * aside as it was (`playlistEmptied`, migration 59), so a song another
   * device puts in it meanwhile — or an Undo — brings it back, and noted in
   * `removed_playlists` by the database itself. The ids let go of.
   */
  letGoEmptied(ids: readonly number[], emptiedAt?: string): number[] {
    return this.#db.transaction(() =>
      ids.filter(id => {
        if (!this.#leftEmpty.get(id)) return false
        // Marked as one that went with its last songs (`emptied`), as a
        // device's `playlistEmptied` marks it: once back, it goes again as
        // soon as it has no songs.
        if (emptiedAt) this.#markEmptied.run(emptiedAt, id)
        this.#keepAside.run(id)
        this.#delete.run(id)
        return true
      }),
    )()
  }

  /** A kept playlist that went with its last songs, by its uid. */
  emptied(uid: string): EmptiedPlaylist | null {
    const row = this.#emptied.get(uid)
    return row ? emptiedPlaylist(row) : null
  }

  /** One that went with its last songs from this server, by the id it had here. */
  emptiedById(id: number): EmptiedPlaylist | null {
    const row = this.#emptiedById.get(id)
    return row ? emptiedPlaylist(row) : null
  }

  allEmptied(): EmptiedPlaylist[] {
    return this.#allEmptied.all().map(emptiedPlaylist)
  }

  /** One a snapshot kept aside, for a server taking the bucket's library. */
  addEmptied(playlist: Omit<EmptiedPlaylist, 'id'>): void {
    this.#addEmptied.run({
      uid: playlist.uid,
      name: playlist.name,
      description: playlist.description,
      pinned: playlist.pinned ? 1 : 0,
      createdAt: playlist.createdAt,
      updatedAt: playlist.updatedAt,
      stamps: JSON.stringify(playlist.stamps),
      songStamps: JSON.stringify(playlist.songStamps),
    })
  }

  /**
   * One that went with its last songs, back as it was, stamps and all, under
   * the id it had. Its id here, or null when it is not one that went that way.
   */
  bringBack(uid: string): number | null {
    return this.#db.transaction((): number | null => {
      const playlist = this.emptied(uid)
      if (!playlist) return null
      const made = this.#bringBack.run(uid)
      this.#restoreStamps.run('playlist', uid, JSON.stringify(playlist.stamps))
      this.#restoreStamps.run('playlistSong', uid, JSON.stringify(playlist.songStamps))
      this.#forgetEmptied.run(uid)
      // Back, so nothing to keep a snapshot from giving back.
      this.#unremove.run(uid)
      return playlist.id ?? Number(made.lastInsertRowid)
    })()
  }

  /**
   * Edit one kept aside: a rename, a pin or a new order made meanwhile by a
   * device that had not heard is there when it comes back.
   */
  updateEmptied(playlist: Omit<EmptiedPlaylist, 'id' | 'createdAt'>): void {
    this.#updateEmptied.run({
      uid: playlist.uid,
      name: playlist.name,
      description: playlist.description,
      pinned: playlist.pinned ? 1 : 0,
      updatedAt: playlist.updatedAt,
      stamps: JSON.stringify(playlist.stamps),
      songStamps: JSON.stringify(playlist.songStamps),
    })
  }

  /** For good: true when it was kept aside. */
  forgetEmptied(uid: string): boolean {
    return this.#forgetEmptied.run(uid).changes > 0
  }

  /**
   * Note that the playlist was just started. Leaves `updated_at` alone:
   * playing a list is not editing it, and sync reads that column as "changed".
   */
  markPlayed(id: number): void {
    this.#markPlayed.run(id)
  }

  /** Ordered song ids, resolving a live playlist's rules on the fly. */
  songIds(playlist: Pick<Playlist, 'id' | 'kind' | 'rules'>): number[] {
    if (playlist.kind === 'live') {
      if (!playlist.rules) return []
      // In the order kept by hand, which the playlist's own items hold.
      return inKeptOrder(this.#itemIds(playlist.id), this.#matched(playlist.rules))
    }
    return this.#itemIds(playlist.id)
  }

  #itemIds(playlistId: number): number[] {
    return this.#items.all(playlistId).map(row => row.song_id)
  }

  /**
   * Every song in at least one playlist, live ones resolved as they stand.
   * Without the counts `all()` works out for every live playlist, which a
   * caller after only the ids would pay for and throw away.
   */
  everySongId(): Set<number> {
    const ids = new Set<number>()
    for (const row of this.#kinds.all()) {
      const shape = playlistRules(
        row.kind === 'live' ? 'live' : 'manual',
        row.kind === 'live' ? this.#parseRules(row.rules) : null,
      )
      for (const id of this.songIds({ id: row.id, ...shape })) ids.add(id)
    }
    return ids
  }

  /** Whether any live playlist's songs move with the clock alone (shared `followsTheClock`). */
  followTheClock(): boolean {
    return this.#kinds.all().some(row => {
      const rules = row.kind === 'live' ? this.#parseRules(row.rules) : null
      return rules !== null && followsTheClock(rules)
    })
  }

  /** Append or insert songs, keeping positions dense and ordered. */
  add(playlistId: number, songIds: readonly number[], position?: number): void {
    this.#db.transaction(() => {
      if (position === undefined) {
        let next = (this.#maxPosition.get(playlistId)?.max ?? -1) + 1
        for (const songId of songIds) this.#insertItem.run(playlistId, songId, next++)
      } else {
        // Inserting in the middle: rebuild the order rather than shuffling
        // positions in place, which is simpler to reason about and cheap at
        // playlist scale.
        const existing = this.#items.all(playlistId).map(row => row.song_id)
        this.#replaceItems(playlistId, insertedAt(existing, songIds, position))
      }
      this.#touch.run(playlistId)
    })()
  }

  /**
   * Every place one song has in a playlist, given to another (`SongMerge`):
   * taken where the other is not there already, and let go where it is. The
   * uids of the playlists whose place it took.
   */
  givePlaces(fromId: number, intoId: number): string[] {
    return this.#db.transaction(() => {
      const places = this.#placesOfSong.all(fromId)
      const taken: string[] = []
      for (const place of places) {
        if (this.#hasItem.get(place.playlist_id, intoId)) {
          this.#removeItem.run(place.playlist_id, fromId)
          continue
        }
        this.#takePlace.run(intoId, place.playlist_id, fromId)
        taken.push(place.uid)
      }
      return taken
    })()
  }

  remove(playlistId: number, songId: number): void {
    this.#db.transaction(() => {
      this.#removeItem.run(playlistId, songId)
      this.#touch.run(playlistId)
    })()
  }

  /**
   * Take several songs out at once. Returns how many were actually in it.
   *
   * One transaction, so a multi-select removal is one atomic edit of the
   * playlist rather than a visible cascade of single removals.
   */
  removeMany(playlistId: number, songIds: readonly number[]): number {
    if (songIds.length === 0) return 0
    const run = this.#db.transaction((ids: readonly number[]) => {
      let affected = 0
      for (const songId of ids) affected += this.#removeItem.run(playlistId, songId).changes
      this.#touch.run(playlistId)
      return affected
    })
    return run([...new Set(songIds)])
  }
  /**
   * Songs taken out by hand. Taking out the last of a kept playlist's songs
   * lets it go too, marked (`emptiedAt`), as one exists once it has a song.
   * Not when it undoes an add (`keep`): a playlist that was empty before the
   * add stays, as it was — unless it went with its last songs once
   * (`emptied`): then it was kept aside before the add, and goes back there,
   * as it does on a device. How many were taken out.
   */
  takeOut(
    playlistId: number,
    songIds: readonly number[],
    options: { keep: boolean; emptiedAt: string },
  ): number {
    const taken = this.removeMany(playlistId, songIds)
    if (taken === 0) return 0
    if (!options.keep) this.letGoEmptied([playlistId], options.emptiedAt)
    else if (this.#markedEmptied.get(playlistId)) this.letGoEmptied([playlistId])
    return taken
  }

  /**
   * Replace the order wholesale.
   *
   * Ids that are not currently in the playlist are ignored, and ids the client
   * did not mention are appended in their existing order — so a stale client
   * reordering an old view cannot silently delete tracks.
   *
   * A playlist that follows tags has no items of its own until the first time
   * it is put in an order by hand, so "currently in the playlist" there is the
   * rule's own answer; without that the first reorder filtered every id away
   * and stored nothing.
   */
  reorder(playlistId: number, songIds: readonly number[]): void {
    this.#db.transaction(() => {
      const playlist = this.byId(playlistId)
      const existing =
        playlist && playlist.kind === 'live'
          ? this.songIds(playlist)
          : this.#items.all(playlistId).map(row => row.song_id)
      this.#replaceItems(playlistId, reordered(existing, songIds))
      this.#touch.run(playlistId)
    })()
  }

  /** The playlist's own items, all of them, in this order. Caller wraps this in a transaction. */
  #replaceItems(playlistId: number, songIds: readonly number[]): void {
    this.#clearItems.run(playlistId)
    songIds.forEach((songId, index) => this.#insertItem.run(playlistId, songId, index))
  }
}
