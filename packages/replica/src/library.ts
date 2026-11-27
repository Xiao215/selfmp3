import {
  BUCKET_CAP_CODE,
  CHANGES_HEADER,
  CLOUD_FILES_KEY,
  DOORMAN_ERROR,
  DOORMAN_PATHS,
  DoormanError,
  CloudSnapshotSchema,
  DoormanChangesSchema,
  DoormanListSchema,
  HlcClock,
  LOG_FILE_MAX_CHANGES,
  LOG_FOLDER,
  SNAPSHOTS_FOLDER,
  applyChanges,
  logFile,
  logKey,
  messageOf,
  newCloudDeviceId,
  newestSnapshotKey,
  parseChangesHeader,
  readLogFile,
  toSqliteTime,
  unfoldedLogKeys,
  type Change,
  type CloudSnapshot,
  type LibraryVersion,
  type LogFile,
  type SyncLibrary,
} from '@selfmp3/shared'
import type { EditContext } from './edits.js'
import { bucketHold } from './hold.js'
import {
  BASE_KEY,
  IDS_KEY,
  KEPT_KEYS,
  LOGS_KEY,
  LOOK_KEY,
  NEVER_LOOKED,
  OUTBOX_KEY,
  PLAYED_KEY,
  PLAYLISTS_KEY,
  STATE_KEY,
  emptySnapshot,
  localChanges,
  outboxSignature,
  storedBase,
  storedIds,
  storedLogs,
  storedLook,
  storedOutbox,
  storedPlayed,
  storedVersion,
  type KeptBase,
  type Look,
  type Outbox,
} from './kept.js'
import { bucketText, createLibraryFiles, type LibraryFilesApi } from './libraryFiles.js'
import { latestStamp, replay, replayedSnapshot } from './replay.js'
import { NO_IDS, snapshotToLibrary, type CloudLibrary, type LocalIds } from './snapshotLibrary.js'
import type { CloudPlatform, CloudResponse } from './platform.js'
import type { CloudSession, CloudSessionApi } from './session.js'

/**
 * This device's copy of the library (docs/SYNC.md).
 *
 * The newest snapshot in the bucket, with every change it has not folded in
 * yet replayed on top: other devices' log files, this device's own, and the
 * changes this device has made but not uploaded yet — its outbox. An edit
 * here lands in the outbox and in the library at once, and goes up in the
 * background, a batch at a time, as this device's next log file.
 *
 * Everything is kept in IndexedDB, so the library opens, and takes edits,
 * with no connection at all. The bucket is asked again when the app asks for
 * the library and it has not been asked for a little while; in between, what
 * this device has is the library.
 */

/**
 * Within this long of the last look at the bucket, the library is answered
 * from here.
 *
 * A look asks the doorman's change counter first (`/v1/changes`), which costs
 * the bucket nothing, and lists `log/` and `snapshots/` only when it has moved.
 * While the counter cannot be read, every look is those two listings, and the
 * bucket counts listings against a daily allowance (docs/SYNC.md, "Caps"): a
 * look every minute or so, from one open tab, was most of the allowance on its
 * own. So a device that has no counter to go by looks a good deal less often.
 * One that has looks every twenty seconds: the counter costs the bucket
 * nothing, and a song deleted on another device went on playing here for two
 * minutes at a minute's wait.
 */
const FRESH_MS = 20_000
const LISTED_FRESH_MS = 5 * 60_000
/**
 * A counter that has not moved stands in for a listing for at most this long:
 * it only sees what goes through the doorman, and a server given the bucket's
 * key directly writes snapshots past it.
 */
const COUNTER_TRUSTED_MS = 30 * 60_000
/** Edits made within this long of each other go up as one file. */
const FLUSH_DELAY_MS = 1_500
const FLUSH_RETRY_MS = [5_000, 15_000, 60_000, 300_000]
/**
 * How long after another tab's edit this one sends what that tab left: well
 * after that tab would have sent it itself, so two open tabs do not both send
 * every edit — the second finds the outbox empty and asks the doorman nothing.
 */
const OTHERS_FLUSH_DELAY_MS = 10_000
const LOG_READS_AT_ONCE = 6

/**
 * Whether a moment is less than `ms` ago. One after now is not: the clock was
 * put back since (a fast clock corrected, a wrong date fixed), and taking it
 * for recent kept a look from being due again until the clock caught up — a
 * tab that saw no other device's edit for an hour, or a day.
 */
function within(at: number, ms: number, now = Date.now()): boolean {
  return at <= now && now - at < ms
}

/** A log file read and found, rather than gone or not answered. */
const isRead = (file: LogFile | 'gone' | null | undefined): file is LogFile =>
  typeof file === 'object' && file !== null

interface Replica {
  base: KeptBase
  /**
   * Whether the base is kept on the device yet. A bucket with no snapshot in
   * it has the same base as a device that has never looked, and that first
   * look still has to be written down: its presence is what lets the next
   * open answer without the network.
   */
  baseStored: boolean
  /** Log files the base has not folded in, by key. */
  logs: Map<string, LogFile>
  outbox: Outbox
  clock: HlcClock
  library: SyncLibrary
  view: CloudLibrary
  /** When each playlist was last started here, by uid: kept on this device alone. */
  played: Readonly<Record<string, string>>
  /**
   * `library` has changes `view` does not show yet: plays, recorded
   * without rebuilding the view (`recordChanges`' `deferView`). The next read
   * rebuilds it, once for however many there were.
   */
  viewStale: boolean
  /**
   * When the bucket was last looked at (`checkedAt`) and last listed
   * (`listedAt`), and the change counter as it stood before that listing —
   * or as this device's own writes have moved it since. Null when it could not
   * be read.
   */
  look: Look
  /**
   * The next read waits for a look at the bucket rather than answering first:
   * "Check for new songs", or a look in the background that failed in a way
   * the app has to be told about.
   */
  mustCheck: boolean
}

/** What `show` last wrote, kept so the next edit compares with it rather than reading it back. */
interface Written {
  readonly ids: LocalIds
  readonly files: unknown
  readonly playlistSongs: unknown
  readonly version: number
}

interface RecordOptions {
  /**
   * Leave the view as it is until something reads it. For plays:
   * the outbox sends a phone's waiting plays one at a time, and rebuilding the
   * whole library for each — replaying it, and writing it to the device — was
   * the most expensive thing a play did. The edit may read only ids from the
   * view it is handed, and its answer must not read the view at all.
   */
  readonly deferView?: boolean
}

/**
 * What an app asks of its copy of the library. Properties rather than methods,
 * for the same reason as the session's: these are closures over one platform
 * and are meant to be taken apart.
 */
export interface CloudLibraryApi extends LibraryFilesApi {
  loadCloudLibrary: (session: CloudSession) => Promise<CloudLibrary>
  /**
   * The library from this device's copy, without looking at the bucket
   * however long it has been: for answers that hardly ever change — where the
   * server is, which uid is which song — and are asked for every few seconds.
   * A look that a library read starts brings them up to date.
   */
  peekCloudLibrary: (session: CloudSession) => Promise<CloudLibrary>
  markCloudLibraryStale: () => void
  /**
   * Hear about a look at the bucket, made in the background, that changed the
   * library — so an app that was answered from this device's copy can ask
   * again. Answers the way to stop listening.
   */
  onCloudLibraryChanged: (listener: () => void) => () => void
  cloudLibraryVersion: (session: CloudSession) => Promise<LibraryVersion>
  recordChanges: <T>(
    session: CloudSession,
    build: (ctx: EditContext) => { changes: readonly Change[]; answer: (view: CloudLibrary) => T },
    options?: RecordOptions,
  ) => Promise<T>
  /** A playlist was started: this device's "Recently played" order. False for one it does not have. */
  markPlaylistPlayed: (session: CloudSession, playlistId: number) => Promise<boolean>
  pendingCloudChanges: () => number
  /**
   * Whether those are waiting because sending them failed — the bucket
   * refusing writes, a network that answers nothing — and not just because
   * they were made a moment ago. Retried by itself; true until a send goes up.
   */
  cloudChangesStuck: () => boolean
  /**
   * The same, read from what this device keeps rather than the library in
   * memory: for a device with none open — signed out by the doorman, and
   * opened again — whose outbox is kept for the next sign-in.
   */
  keptCloudChanges: () => Promise<number>
  flushCloudChanges: () => Promise<void>
  forgetCloudLibrary: () => Promise<void>
}

/**
 * Plain data — what IndexedDB hands back — compared by value. The library's
 * files and playlist members are records of strings and numbers, so this is
 * all the comparing they need.
 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false
  if (Array.isArray(a) !== Array.isArray(b)) return false
  const aKeys = Object.keys(a)
  if (aKeys.length !== Object.keys(b).length) return false
  const aRecord = a as Record<string, unknown>
  const bRecord = b as Record<string, unknown>
  return aKeys.every(key => key in bRecord && sameValue(aRecord[key], bRecord[key]))
}

/** Everything below closes over one device's platform, so there is no module state. */
export function createCloudLibrary(
  platform: CloudPlatform,
  sessionApi: CloudSessionApi,
): CloudLibraryApi {
  const { store } = platform
  const warn = (message: string): void => platform.warn?.(message)

  let replica: Replica | null = null
  let opening: Promise<Replica> | null = null
  /** Bumped on signing out, so a look at the bucket that began before it writes nothing after. */
  let generation = 0
  /**
   * What this device last put under IDS_KEY, CLOUD_FILES_KEY, PLAYLISTS_KEY and
   * STATE_KEY, or null before it has looked. Most edits change none of the
   * first three — a love, a tag, a rename — and each is the size of the
   * library, so it is written only when it is different.
   */
  let written: Written | null = null
  const listeners = new Set<() => void>()

  /**
   * One change to the replica at a time.
   *
   * A look at the bucket replaces the replayed library wholesale, and an edit
   * applies itself to the one there. With the look now running in the
   * background, the two can meet: a replay that read the outbox just before an
   * edit was added to it would drop that edit from the screen. The network is
   * asked outside this; only the few steps that swap state in are inside.
   */
  let tail: Promise<unknown> = Promise.resolve()
  function exclusive<T>(run: () => Promise<T>): Promise<T> {
    const result = tail.then(run, run)
    tail = result.catch(() => undefined)
    return result
  }

  // --- Opening ------------------------------------------------------------------------

  function asOutbox(value: unknown, changes: boolean): Outbox {
    return (
      storedOutbox(value, changes, warn) ?? {
        device: newCloudDeviceId(platform.deviceKind),
        last: null,
        nextSeq: 1,
        pending: [],
        inflight: null,
      }
    )
  }

  /** The outbox, changed in one IndexedDB transaction, so two tabs never undo each other. */
  async function changeOutbox(
    change: (outbox: Outbox) => Outbox,
    { check = false }: { check?: boolean } = {},
  ): Promise<Outbox> {
    const next = (await store.update(OUTBOX_KEY, current =>
      change(asOutbox(current, check)),
    )) as Outbox
    if (replica) replica.outbox = next
    return next
  }

  async function open(session: CloudSession): Promise<Replica> {
    if (replica) return replica
    if (opening) return opening
    // Signing out while this runs is a different account by the time it ends:
    // what it read must not become the library the next sign-in is answered from.
    const began = generation
    const attempt: Promise<Replica> = (async () => {
      const r = await exclusive(() => openKept(began))
      // Never read from the bucket: there is nothing here to show without it,
      // so a failure here leaves nothing behind to be shown instead. A device
      // that has read it before answers from its copy at once, and looks in
      // the background (loadCloudLibrary).
      if (!r.baseStored) {
        // Reads refused for the day: the snapshot would be refused too, and
        // every screen asking again listed the bucket again first, spending
        // the listings' allowance on an answer known before asking.
        const held = bucketHold('read')
        if (held) throw new DoormanError(502, BUCKET_CAP_CODE, held.message)
        await refresh(r, session, { list: true })
      }
      if (began !== generation) throw signedOut()
      replica = r
      listenForConnection()
      // Anything left over from last time goes up now.
      if (localChanges(r.outbox).length > 0) scheduleFlush(0)
      return r
    })().finally(() => {
      if (opening === attempt) opening = null
    })
    opening = attempt
    return attempt
  }

  /**
   * The replica from what this device kept, shown. In the lock, as signing
   * out removes what is kept in it: begun before a sign-out, this finishes
   * first and the removal follows; begun after, it writes nothing.
   */
  async function openKept(began: number): Promise<Replica> {
    if (began !== generation) throw signedOut()
    const outbox = await changeOutbox(current => current, { check: true })
    const kept = storedBase(await store.read(BASE_KEY), warn)
    const base = kept?.base ?? null
    if (kept?.upgraded) await store.write(BASE_KEY, kept.base)
    const r: Replica = {
      base: base ?? { key: null, snapshot: null },
      baseStored: base !== null,
      logs: storedLogs(await store.read(LOGS_KEY), warn),
      outbox,
      clock: new HlcClock(outbox.device, { last: outbox.last }),
      library: replay(null, [], []),
      view: snapshotToLibrary(emptySnapshot(), NO_IDS, 0),
      played: storedPlayed(await store.read(PLAYED_KEY)),
      viewStale: false,
      // Only with the copy it describes: a look without a base to go with it says nothing.
      look: base ? storedLook(await store.read(LOOK_KEY)) : NEVER_LOOKED,
      mustCheck: false,
    }
    await rebuild(r)
    return r
  }

  /** Replay everything from the base again, and show the result. */
  async function rebuild(r: Replica): Promise<void> {
    const local = localChanges(r.outbox)
    const seen = latestStamp(r.base.snapshot)
    if (seen) r.clock.observe(seen)
    for (const file of r.logs.values())
      for (const change of file.changes) r.clock.observe(change.hlc)
    for (const change of local) r.clock.observe(change.hlc)
    r.library = replay(r.base.snapshot, r.logs.values(), local)
    await show(r)
  }

  /** Turn the replayed library into what the app shows, and keep what the service worker reads. */
  async function show(r: Replica): Promise<void> {
    r.viewStale = false
    // Compared with what the store holds the first time, and with what was
    // last written after that: a read, or a walk over plain values, is much
    // cheaper than putting the whole library through IndexedDB again. The
    // version is kept the same way, rather than read back before every edit.
    const before = (written ??= await readWritten())
    const previous = replica?.view.ids ?? before.ids
    const version = before.version + 1
    r.view = snapshotToLibrary(
      replayedSnapshot(r.library, r.base.snapshot),
      previous,
      version,
      r.played,
    )
    // Ids are only ever added, and every one added moves `next` on.
    if (before.ids.next !== r.view.ids.next) await store.write(IDS_KEY, r.view.ids)
    if (!sameValue(before.files, r.view.files)) await store.write(CLOUD_FILES_KEY, r.view.files)
    if (!sameValue(before.playlistSongs, r.view.playlistSongs)) {
      await store.write(PLAYLISTS_KEY, r.view.playlistSongs)
    }
    await store.write(STATE_KEY, { version })
    written = { ids: r.view.ids, files: r.view.files, playlistSongs: r.view.playlistSongs, version }
  }

  /** What the store holds under the keys `show` writes, read once per sign-in. */
  async function readWritten(): Promise<Written> {
    return {
      ids: storedIds(await store.read(IDS_KEY)),
      files: await store.read(CLOUD_FILES_KEY),
      playlistSongs: await store.read(PLAYLISTS_KEY),
      version: storedVersion(await store.read(STATE_KEY)),
    }
  }

  // --- Reading the bucket -------------------------------------------------------------

  async function listKeys(session: CloudSession, prefix: string): Promise<string[]> {
    const keys: string[] = []
    let cursor: string | null = null
    do {
      const response = await sessionApi.doormanFetch(session, DOORMAN_PATHS.listing(prefix, cursor))
      const page = DoormanListSchema.parse(await response.json())
      keys.push(...page.objects.map(object => object.key))
      cursor = page.cursor
    } while (cursor)
    return keys
  }

  async function fetchSnapshot(
    session: CloudSession,
    key: string,
  ): Promise<CloudSnapshot | 'gone'> {
    const response = await sessionApi.doormanFetch(session, DOORMAN_PATHS.file(key))
    if (response.status === 404) return 'gone'
    return CloudSnapshotSchema.parse(JSON.parse(await bucketText(platform, response)))
  }

  /** A log file, or `gone` when it went after the listing; one that cannot be read counts as empty. */
  async function fetchLog(session: CloudSession, key: string): Promise<LogFile | 'gone' | null> {
    const response = await sessionApi.doormanFetch(session, DOORMAN_PATHS.file(key))
    if (response.status === 404) return 'gone'
    let json: unknown = null
    try {
      json = JSON.parse(await bucketText(platform, response))
    } catch {
      // Read as nothing, below.
    }
    const read = readLogFile(json)
    if (!read.ok) {
      warn(`skipping a log file this version cannot read (${key})`)
      return null
    }
    return read.file
  }

  /** The last listing a look made and could not finish reading, and the counter it was made at. */
  let unread: { changes: string; logKeys: string[]; newest: string | null } | null = null

  /**
   * Where the doorman's change counter stands, or null when it cannot be
   * asked. Then the look lists; a doorman that cannot be reached will say so
   * there.
   */
  async function readCounter(session: CloudSession): Promise<string | null> {
    try {
      const response = await sessionApi.doormanFetch(session, DOORMAN_PATHS.changes)
      return DoormanChangesSchema.parse(await response.json()).changes
    } catch {
      return null
    }
  }

  /**
   * This device's own write or delete moved the counter: from where this
   * device held it, it is where the doorman says now, since nothing else came
   * between. Anything else leaves it, and the next look lists.
   */
  async function followOwnChange(r: Replica, response: CloudResponse): Promise<void> {
    const moved = parseChangesHeader(response.headers.get(CHANGES_HEADER))
    if (!moved || r.look.changes !== moved.before) return
    r.look = { ...r.look, changes: moved.after }
    await store.write(LOOK_KEY, r.look)
  }

  /**
   * Look at the bucket: the newest snapshot, and every log file it has not
   * folded in — never one it has, so a device new to the library reads the
   * snapshot and the last few changes, however long the library's history.
   * The logs are listed first: a file tidied away after the listing (by the
   * server, docs/SYNC.md "Tidying up") means a newer snapshot has it, and one
   * more look finds that snapshot. A device never deletes a log file itself,
   * its own included: only the server knows when nobody needs one any more.
   *
   * The change counter is asked before either listing. Where it stands as
   * this device left it, and the last listing is recent enough to trust it,
   * nothing has been written since and nothing is listed. `list` lists
   * whatever it says: a look asked for by name ("Check for new songs", an
   * import that has just finished) should see what the bucket holds, counted
   * or not.
   */
  async function refresh(
    r: Replica,
    session: CloudSession,
    { list }: { list: boolean },
  ): Promise<boolean> {
    const began = generation
    const startedAt = Date.now()
    const counter = await readCounter(session)
    if (
      !list &&
      counter !== null &&
      counter === r.look.changes &&
      within(r.look.listedAt, COUNTER_TRUSTED_MS, startedAt)
    ) {
      // Kept as it stands when the look settles: an upload of this device's
      // own may have moved it on meanwhile.
      return settleLook(r, began, r.base, r.logs, held => ({ ...held, checkedAt: Date.now() }))
    }

    // Read across both attempts: a file tidied away between the listing and
    // its read sends the look round again, and what it did read still holds.
    const fetched = new Map<string, LogFile | 'gone' | null>()
    for (let attempt = 0; attempt < 2; attempt++) {
      // Listed already for this very counter, by a look that could not read
      // what it found — the bucket refusing reads for the day while it still
      // answers listings. Listing again would find the same; only the reads
      // are tried again (and are held, while the refusal lasts).
      const reuse =
        attempt === 0 && !list && counter !== null && unread?.changes === counter ? unread : null
      const logKeys = reuse?.logKeys ?? (await listKeys(session, LOG_FOLDER))
      const newest = reuse
        ? reuse.newest
        : newestSnapshotKey(await listKeys(session, SNAPSHOTS_FOLDER))
      unread = counter === null ? null : { changes: counter, logKeys, newest }

      let base = r.base
      if (newest !== base.key) {
        const snapshot = newest ? await fetchSnapshot(session, newest) : null
        if (snapshot === 'gone') continue
        base = { key: newest, snapshot }
      }

      const upTo = base.snapshot?.upTo ?? {}
      const wanted = unfoldedLogKeys(logKeys, upTo)
      const missing = wanted.filter(key => !r.logs.has(key) && !isRead(fetched.get(key)))
      for (let start = 0; start < missing.length; start += LOG_READS_AT_ONCE) {
        const batch = missing.slice(start, start + LOG_READS_AT_ONCE)
        const files = await Promise.all(batch.map(key => fetchLog(session, key)))
        batch.forEach((key, index) => fetched.set(key, files[index] ?? null))
      }
      if (attempt === 0 && missing.some(key => fetched.get(key) === 'gone')) continue

      const logs = new Map<string, LogFile>()
      for (const key of wanted) {
        const file = r.logs.get(key) ?? fetched.get(key)
        if (file && file !== 'gone') logs.set(key, file)
      }
      // One of this device's own files, uploaded moments ago and not listed yet.
      for (const [key, file] of r.logs) {
        if (
          !logs.has(key) &&
          file.device === r.outbox.device &&
          file.seq > (upTo[file.device] ?? 0)
        ) {
          logs.set(key, file)
        }
      }

      // The counter as it stood before the listings: a write during them moved
      // it past this, so the next look lists again rather than miss it.
      const changed = await settleLook(r, began, base, logs, () => ({
        checkedAt: Date.now(),
        listedAt: startedAt,
        changes: counter,
      }))
      unread = null
      return changed
    }
    return false
  }

  /**
   * Take in what a look found — a new base, other logs, or the same ones when
   * the counter said nothing had changed — and whatever another tab added to
   * the outbox meanwhile. Says whether the library is different now.
   */
  function settleLook(
    r: Replica,
    began: number,
    base: Replica['base'],
    logs: Map<string, LogFile>,
    look: (held: Look) => Look,
  ): Promise<boolean> {
    return exclusive(async () => {
      // Signed out while the bucket was being asked: nothing of it is wanted now.
      if (began !== generation) return false
      const baseChanged = base !== r.base
      // Another tab may have added to the outbox — or flushed it into LOGS_KEY — since.
      const outbox = storedOutbox(await store.read(OUTBOX_KEY), true, warn) ?? r.outbox
      const outboxChanged = outboxSignature(outbox) !== outboxSignature(r.outbox)
      if (outbox.last) r.clock.observe(outbox.last)

      const mergedLogs = new Map(logs)
      const upTo = base.snapshot?.upTo ?? {}
      const keptLogs = storedLogs(await store.read(LOGS_KEY), warn)
      for (const [key, file] of keptLogs) {
        if (
          !mergedLogs.has(key) &&
          file.device === outbox.device &&
          file.seq > (upTo[file.device] ?? 0)
        ) {
          mergedLogs.set(key, file)
        }
      }
      // Every file kept here is the one already held under the same key
      // (`r.logs.get` comes first above), so the same keys are the same logs.
      const logsChanged =
        mergedLogs.size !== r.logs.size || [...mergedLogs.keys()].some(key => !r.logs.has(key))

      r.outbox = outbox
      r.mustCheck = false
      if (baseChanged || !r.baseStored) {
        await store.write(BASE_KEY, base)
        r.baseStored = true
      }
      r.look = look(r.look)
      await store.write(LOOK_KEY, r.look)
      // The usual answer: nothing new anywhere. Replaying and rewriting the
      // whole library to arrive where it already is was most of what a look
      // at the bucket cost.
      if (!baseChanged && !logsChanged && !outboxChanged) return false

      r.base = base
      r.logs = mergedLogs
      if (logsChanged) await store.write(LOGS_KEY, Object.fromEntries(mergedLogs))
      await rebuild(r)
      return true
    })
  }

  // --- The library, as the app asks for it ---------------------------------------------

  /** Offline, or the doorman having a moment: this device's copy is the library meanwhile. */
  function passing(error: unknown): boolean {
    return error instanceof DoormanError && error.unanswered
  }

  /**
   * The library, from this device's copy.
   *
   * A look at the bucket that is due happens behind the answer rather than in
   * front of it, so opening the app does not wait on two listings and every
   * log file to show a library that is already here. What the look finds
   * reaches the app through `onCloudLibraryChanged`. Only a look asked for by
   * name — or the very first, with nothing here yet (open) — is waited for.
   */
  async function loadCloudLibrary(session: CloudSession): Promise<CloudLibrary> {
    const r = await open(session)
    if (r.mustCheck) {
      // A look already under way may have listed the bucket before whatever
      // this one is being asked to find: wait for it, then look again.
      await background?.catch(() => undefined)
      try {
        await refresh(r, session, { list: true })
      } catch (error) {
        if (!passing(error)) throw error
        // Asked for and not answered: offline, or the bucket refusing. The
        // copy answers, and the next read does not wait on the network again,
        // as a look in the background that failed does not (lookInBackground).
        r.mustCheck = false
        r.look = { ...r.look, checkedAt: Date.now() }
      }
    } else if (!within(r.look.checkedAt, r.look.changes === null ? LISTED_FRESH_MS : FRESH_MS)) {
      lookInBackground(r, session)
    }
    return currentView(r)
  }

  async function peekCloudLibrary(session: CloudSession): Promise<CloudLibrary> {
    return currentView(await open(session))
  }

  /** The view with every deferred change in it (`RecordOptions.deferView`). */
  async function currentView(r: Replica): Promise<CloudLibrary> {
    if (r.viewStale) {
      await exclusive(async () => {
        if (r.viewStale) await show(r)
      })
    }
    return r.view
  }

  let background: Promise<void> | null = null

  function lookInBackground(r: Replica, session: CloudSession): void {
    background ??= (async () => {
      try {
        if (await refresh(r, session, { list: false })) announce()
      } catch (error) {
        if (passing(error)) {
          // Not asked again on every read while the bucket cannot answer:
          // after the usual wait, like a look that found nothing.
          r.look = { ...r.look, checkedAt: Date.now() }
          return
        }
        // Signed out elsewhere, say. Nobody was waiting to hear it, so the
        // next read waits for a look of its own, and says so the way it
        // always did — and the app is told to make that read.
        warn(`the bucket could not be read: ${messageOf(error)}`)
        r.mustCheck = true
        announce()
      }
    })().finally(() => {
      background = null
    })
  }

  function announce(): void {
    for (const listener of [...listeners]) {
      try {
        listener()
      } catch (error) {
        warn(`a library listener threw: ${messageOf(error)}`)
      }
    }
  }

  function onCloudLibraryChanged(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  /** Look at the bucket on the next read, and wait for it, whenever the last look was: "Check for new songs". */
  function markCloudLibraryStale(): void {
    if (replica) {
      replica.look = { ...replica.look, checkedAt: 0 }
      replica.mustCheck = true
    }
  }

  async function cloudLibraryVersion(session: CloudSession): Promise<LibraryVersion> {
    const view = await loadCloudLibrary(session)
    return { version: view.library.version, songCount: view.library.songs.length }
  }

  /**
   * Make an edit: `build` turns it into changes against the library as it is,
   * and says what to answer with once they are applied. The changes land here
   * at once and go up shortly after. Throws what `build` throws, having
   * recorded nothing.
   */
  async function recordChanges<T>(
    session: CloudSession,
    build: (ctx: EditContext) => { changes: readonly Change[]; answer: (view: CloudLibrary) => T },
    options: RecordOptions = {},
  ): Promise<T> {
    const r = await open(session)
    return exclusive(async () => {
      // Signed out since: this account's outbox is gone, and an edit put in
      // a new one would go up into whichever bucket signs in next.
      if (replica !== r) throw signedOut()
      // A deferred edit reads only ids, which plays never change.
      if (!options.deferView && r.viewStale) await show(r)
      const { changes, answer } = build({
        view: r.view,
        stamp: () => r.clock.tick(),
        counted: r.library.counted,
      })
      if (changes.length > 0) {
        // Stamped after everything this device has seen, so applying them on top
        // is the same as replaying from the start.
        applyChanges(r.library, changes)
        await changeOutbox(outbox => ({
          ...outbox,
          last: r.clock.last,
          pending: [...outbox.pending, ...changes],
        }))
        if (options.deferView) r.viewStale = true
        else await show(r)
        scheduleFlush(FLUSH_DELAY_MS)
        platform.outboxNews?.tell()
      }
      return answer(r.view)
    })
  }

  /**
   * Note that a playlist was just started, for the playlists page's "Recently
   * played" order. Kept on this device, not recorded as a change: it moves on
   * every play, and a server keeps it to itself as well. False for a playlist
   * this device does not have.
   */
  async function markPlaylistPlayed(session: CloudSession, playlistId: number): Promise<boolean> {
    const r = await open(session)
    return exclusive(async () => {
      if (replica !== r) throw signedOut()
      const uid = r.view.uids.playlists.get(playlistId)
      if (!uid) return false
      r.played = { ...r.played, [uid]: toSqliteTime(Date.now()) }
      await store.write(PLAYED_KEY, r.played)
      await show(r)
      return true
    })
  }

  /** How many changes made here have not reached the bucket yet. */
  function pendingCloudChanges(): number {
    return replica ? localChanges(replica.outbox).length : 0
  }

  function cloudChangesStuck(): boolean {
    return (retries > 0 || halted) && pendingCloudChanges() > 0
  }

  async function keptCloudChanges(): Promise<number> {
    const outbox = storedOutbox(await store.read(OUTBOX_KEY).catch(() => null), false, warn)
    return outbox ? localChanges(outbox).length : 0
  }

  // --- Uploading ----------------------------------------------------------------------

  let flushTimer: ReturnType<typeof setTimeout> | null = null
  let flushing: Promise<void> | null = null
  let retries = 0
  let halted = false

  function scheduleFlush(delay: number): void {
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = setTimeout(() => {
      flushTimer = null
      void flushCloudChanges()
    }, delay)
  }

  let listening = false
  function listenForConnection(): void {
    if (listening) return
    listening = true
    // Asked of the platform, not of `window`: in React Native `window` IS the
    // global object, so `typeof window === 'undefined'` is false on a phone
    // and execution carries on into `window.addEventListener`, which is not
    // there.
    platform.onWake(() => {
      if (pendingCloudChanges() > 0) scheduleFlush(0)
    })
    platform.outboxNews?.hear(heardOutbox)
  }

  /**
   * Another tab added to the outbox: show its edit here too, and send it if
   * that tab has not by the time this one looks — it may have closed.
   */
  function heardOutbox(): void {
    const r = replica
    if (!r) return
    void exclusive(async () => {
      if (replica !== r) return false
      const outbox = storedOutbox(await store.read(OUTBOX_KEY), true, warn)
      if (outbox?.last) r.clock.observe(outbox.last)
      if (!outbox || outboxSignature(outbox) === outboxSignature(r.outbox)) return false
      r.outbox = outbox
      await rebuild(r)
      return true
    }).then(
      changed => {
        if (changed) announce()
      },
      (error: unknown) => warn(`another tab’s edit could not be read: ${messageOf(error)}`),
    )
    if (!flushTimer) scheduleFlush(OTHERS_FLUSH_DELAY_MS)
  }

  /** Send what is waiting, a file at a time. Resolves once all of it is up, or it cannot be for now. */
  function flushCloudChanges(): Promise<void> {
    flushing ??= (async () => {
      try {
        const session = await sessionApi.loadSession()
        const r = replica
        if (!session || !r) return
        for (;;) {
          const outbox = await exclusive(async () => {
            if (replica !== r) return null
            return changeOutbox(current =>
              current.inflight || current.pending.length === 0
                ? current
                : {
                    ...current,
                    // A file at a time, each no longer than a log file may be.
                    inflight: {
                      seq: current.nextSeq,
                      changes: current.pending.slice(0, LOG_FILE_MAX_CHANGES),
                      writtenAt: new Date().toISOString(),
                    },
                    nextSeq: current.nextSeq + 1,
                    pending: current.pending.slice(LOG_FILE_MAX_CHANGES),
                  },
            )
          })
          const inflight = outbox?.inflight
          if (!outbox || !inflight) break
          const key = logKey(outbox.device, inflight.seq)
          const file = logFile(
            outbox.device,
            inflight.seq,
            inflight.changes,
            new Date(inflight.writtenAt),
          )
          const response = await sessionApi.doormanFetch(session, DOORMAN_PATHS.file(key), {
            method: 'PUT',
            json: file,
          })
          if (!response.ok) {
            throw new DoormanError(
              response.status,
              DOORMAN_ERROR.notFound,
              'the file could not be written',
            )
          }
          // Inside the lock: a look at the bucket swapping `r.logs` in between
          // would otherwise lose this file from both the logs and the outbox.
          const kept = await exclusive(async () => {
            // Signed out meanwhile: everything of this account's here is gone already.
            if (replica !== r) return false
            // Now a log file like any other device's, until a snapshot folds it in.
            r.logs.set(key, file)
            await store.write(LOGS_KEY, Object.fromEntries(r.logs))
            // A play is a log file, and the next look need not list for it.
            await followOwnChange(r, response)
            await changeOutbox(current =>
              current.inflight?.seq === inflight.seq ? { ...current, inflight: null } : current,
            )
            return true
          })
          if (!kept) return
        }
        retries = 0
        halted = false
      } catch (error) {
        // Signed out, or the account has no bucket: signing in again is what fixes it.
        if (
          error instanceof DoormanError &&
          (error.code === DOORMAN_ERROR.unauthorized || error.code === DOORMAN_ERROR.noStorage)
        ) {
          halted = true
          return
        }
        const delay = FLUSH_RETRY_MS[Math.min(retries, FLUSH_RETRY_MS.length - 1)] ?? 60_000
        retries++
        scheduleFlush(delay)
      }
    })().finally(() => {
      flushing = null
    })
    return flushing
  }

  const { files, forgetFiles } = createLibraryFiles(platform, sessionApi, {
    held: () => replica?.view ?? null,
    snapshot: () => replica?.base.snapshot ?? null,
    current: async () => (replica ? currentView(replica) : null),
    load: loadCloudLibrary,
    markStale: markCloudLibraryStale,
  })

  /**
   * Forget everything read from the bucket, and this device's name in it — on
   * signing out. Signed in again, it starts a log of its own under a new name,
   * rather than numbering files the bucket may already have.
   */
  async function forgetCloudLibrary(): Promise<void> {
    replica = null
    opening = null
    unread = null
    generation++
    retries = 0
    halted = false
    forgetFiles()
    if (flushTimer) clearTimeout(flushTimer)
    flushTimer = null
    // In the lock, so an edit or an upload already under way finishes first
    // and nothing it writes outlives the sign-out.
    await exclusive(async () => {
      written = null
      await Promise.all(KEPT_KEYS.map(key => store.remove(key).catch(() => undefined)))
    })
    await platform.textCache?.clear().catch(() => undefined)
  }

  function signedOut(): DoormanError {
    return new DoormanError(401, DOORMAN_ERROR.unauthorized, 'Signed out.')
  }

  return {
    ...files,
    loadCloudLibrary,
    peekCloudLibrary,
    markCloudLibraryStale,
    onCloudLibraryChanged,
    cloudLibraryVersion,
    recordChanges,
    markPlaylistPlayed,
    pendingCloudChanges,
    cloudChangesStuck,
    keptCloudChanges,
    flushCloudChanges,
    forgetCloudLibrary,
  }
}
