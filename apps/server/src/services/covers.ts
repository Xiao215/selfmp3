import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { messageOf } from '@selfmp3/shared'
import type { Config } from '../config.js'
import { fetchPublic, isPublicAddress } from '../http/publicWeb.js'
import type { Logger } from '../logger.js'
import type { SongRepository } from '../repositories/songs.js'
import { cover as coverImage, CoverTooBig, squareCover } from './squareCover.js'

/**
 * This server's copy of every cover, in `data/covers/<id>`.
 *
 * A cover arrives once — read out of a file the inbox sweep found, fetched
 * with an import, or picked by hand — and is kept here rather than re-read
 * from a 6 MB file every time a list of forty songs scrolls past. It is not a
 * cache to throw away: the audio it came from is let go once it is in the
 * bucket (docs/SYNC.md), `/api/art/:id` serves only what is here, and the
 * cloud pass uploads the cover from here. Delete the folder and the covers
 * are gone from this server.
 */

const EXTENSIONS = ['.jpg', '.png', '.webp'] as const

const CONTENT_TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
}

/**
 * What became of a cover given to `save`: kept; refused for good, a picture
 * too big to read; or not written, the disk full say, and worth another try.
 */
type CoverSaved = 'kept' | 'refused' | 'failed'

export class CoverService {
  readonly #dir: string
  readonly #songs: SongRepository
  readonly #logger: Logger
  /** A cover was written: its colour wants reading. */
  onSaved: ((songId: number) => void) | null = null
  /** Thumbnails being made, so requests for the same one share the work. */
  readonly #making = new Map<string, Promise<{ path: string; contentType: string }>>()

  /** Which addresses `saveFromUrl` may reach; tests widen it to this machine. */
  readonly #allowed: (address: string) => boolean

  constructor(
    config: Config,
    songs: SongRepository,
    logger: Logger,
    allowed: (address: string) => boolean = isPublicAddress,
  ) {
    this.#allowed = allowed
    this.#dir = path.join(config.dataDir, 'covers')
    this.#songs = songs
    this.#logger = logger.child('covers')
    fs.mkdirSync(this.#dir, { recursive: true })
  }

  #pathFor(songId: number, extension: string): string {
    return path.join(this.#dir, `${songId}${extension}`)
  }

  /**
   * Keep a song's cover. Written under a name of its own and renamed into
   * place, so a cover's real name only ever holds a whole picture: a write
   * the disk ran out under left an empty file that read as the song's cover
   * (bug bash R3-M11), and a cover it was replacing is kept instead.
   */
  async save(songId: number, given: Buffer, extension: string): Promise<CoverSaved> {
    let partial: string | null = null
    try {
      // Square and a JPEG before it is kept, so every copy of it everywhere is
      // (squareCover.ts). A picture sharp cannot read is kept as it came; one
      // too big to read is not kept at all.
      const { data, extension: squared } = await squareCover(given, extension).catch(
        (error: unknown) => {
          if (error instanceof CoverTooBig) throw error
          return { data: given, extension }
        },
      )
      const ext = (EXTENSIONS as readonly string[]).includes(squared) ? squared : '.jpg'
      const file = this.#pathFor(songId, ext)
      partial = `${file}.${randomUUID()}.partial`
      await fsp.writeFile(partial, data)
      await fsp.rename(partial, file)
      partial = null
      // A cover in another format would stay behind otherwise, a stale file
      // nothing serves: `find` looks only for the format recorded below.
      await Promise.all(
        EXTENSIONS.filter(other => other !== ext).map(other =>
          fsp.rm(this.#pathFor(songId, other), { force: true }),
        ),
      )
      this.#songs.setArt(songId, true, ext)
      // Made from the picture just replaced, and named by its time, so no
      // request would ever ask for them again.
      await this.#dropThumbnails(songId)
      this.onSaved?.(songId)
      return 'kept'
    } catch (error) {
      if (partial) await fsp.rm(partial, { force: true }).catch(() => undefined)
      // Missing art is cosmetic; a placeholder gradient is shown instead.
      this.#logger.warn('could not cache cover art', {
        songId,
        message: messageOf(error),
      })
      return error instanceof CoverTooBig ? 'refused' : 'failed'
    }
  }

  /**
   * Make the covers kept before `save` kept only JPEGs into JPEGs — in the
   * background, at start. Each is saved again, which counts its revision on:
   * phones fetch it afresh, the next cloud pass puts it in the bucket and its
   * packs, and its colour is read again. A JPEG costs a look at its row, so
   * once every cover is one, a start passes straight through. Returns how many
   * it converted.
   *
   * One sharp cannot read is left exactly as it is, unsaved: saving it would
   * keep the same file but count its revision on all the same, and every start
   * would send every device for a cover that never changed.
   */
  async jpegKept(songIds: readonly number[]): Promise<number> {
    let converted = 0
    for (const songId of songIds) {
      const extension = this.#songs.artExt(songId)
      if (extension === null || extension === '.jpg') continue
      const cover = await this.find(songId)
      if (!cover) continue
      try {
        const squared = await squareCover(await fsp.readFile(cover.path), extension).catch(
          () => null,
        )
        if (squared?.extension === '.jpg') {
          await this.save(songId, squared.data, squared.extension)
          // `save` keeps its own failures to itself; the row says whether it took.
          if (this.#songs.artExt(songId) === '.jpg') converted += 1
        }
      } catch (error) {
        this.#logger.warn('could not make a cover a JPEG', { songId, message: messageOf(error) })
      }
      // Between covers, so a big library's pass never holds the server up.
      await setImmediate()
    }
    if (converted > 0) this.#logger.info('made kept covers JPEGs', { converted })
    return converted
  }

  /**
   * A cover at a size, made once and kept beside the originals in `thumbs/`.
   *
   * The originals are whatever the file carried — 1280px and 200 KB is usual —
   * and a phone keeping every cover in a library of thousands wants a fraction
   * of that. Square, cropped to the centre, as every place that draws a cover
   * draws it. The name carries the original's mtime, so replaced art makes a
   * new thumbnail; `save` drops the old ones, and `sweepThumbnails` any left.
   */
  async thumbnail(
    songId: number,
    size: number,
  ): Promise<{ path: string; contentType: string } | null> {
    const cover = await this.find(songId)
    if (!cover) return null
    const stat = await fsp.stat(cover.path)
    const dir = path.join(this.#dir, 'thumbs')
    const file = path.join(dir, `${songId}-${size}-${Math.floor(stat.mtimeMs).toString(16)}.jpg`)
    if (await isFile(file)) return { path: file, contentType: 'image/jpeg' }
    let making = this.#making.get(file)
    if (!making) {
      making = this.#makeThumbnail(songId, size, cover, file).finally(() =>
        this.#making.delete(file),
      )
      this.#making.set(file, making)
    }
    return making
  }

  /**
   * Written under a name of its own and renamed into place, so the thumbnail's
   * real name only ever holds a whole file: a request arriving mid-write would
   * otherwise be sent half a JPEG, and keep it for a week.
   */
  async #makeThumbnail(
    songId: number,
    size: number,
    cover: { path: string; contentType: string },
    file: string,
  ): Promise<{ path: string; contentType: string }> {
    const partial = `${file}.${randomUUID()}.partial`
    try {
      await fsp.mkdir(path.dirname(file), { recursive: true })
      await coverImage(cover.path)
        .rotate()
        .resize(size, size, { fit: 'cover', withoutEnlargement: true })
        .jpeg({ quality: 82, mozjpeg: true })
        .toFile(partial)
      await fsp.rename(partial, file)
      return { path: file, contentType: 'image/jpeg' }
    } catch (error) {
      await fsp.rm(partial, { force: true }).catch(() => undefined)
      // A cover that cannot be resized is still a cover: the original is served.
      this.#logger.warn('could not make a thumbnail', {
        songId,
        size,
        message: messageOf(error),
      })
      return cover
    }
  }

  /** A kept cover, in the format `save` recorded on the row; null for none. */
  async find(songId: number): Promise<{ path: string; contentType: string } | null> {
    const extension = this.#songs.artExt(songId)
    if (extension === null) return null
    const file = this.#pathFor(songId, extension)
    if (!(await isFile(file))) return null
    return { path: file, contentType: CONTENT_TYPES[extension] ?? 'image/jpeg' }
  }

  /**
   * One song's cover, kept for another as well: the song a copy of it was
   * folded into (`SongMerge`), which had none. Synchronous, because it runs
   * inside the fold's transaction, before the copy's own file goes with it.
   */
  copy(fromId: number, intoId: number): void {
    for (const extension of EXTENSIONS) {
      const from = this.#pathFor(fromId, extension)
      if (!fs.existsSync(from)) continue
      try {
        fs.copyFileSync(from, this.#pathFor(intoId, extension))
      } catch (error) {
        this.#logger.warn('could not keep a folded copy’s cover', {
          songId: intoId,
          message: messageOf(error),
        })
      }
      return
    }
  }

  /**
   * A song's cover taken off, leaving it with none: the Undo of a cover Tidy
   * up filled in (docs/features/ai.md, "Filling in what's missing"). The row
   * says so first, so nothing serves the file while it goes; the cloud pass
   * then publishes the song without a cover, as it does any cover replaced.
   */
  async remove(songId: number): Promise<void> {
    this.#songs.setArt(songId, false, null)
    await this.delete(songId)
  }

  async delete(songId: number): Promise<void> {
    for (const extension of EXTENSIONS) {
      await fsp.rm(this.#pathFor(songId, extension), { force: true }).catch(() => undefined)
    }
    await this.#dropThumbnails(songId)
  }

  /**
   * Delete every thumbnail no request would ask for: of a song with no cover
   * kept, or made from a picture since replaced. Returns how many went.
   */
  async sweepThumbnails(): Promise<number> {
    let swept = 0
    for (const name of await this.#thumbnailNames()) {
      // One being written right now.
      if (name.endsWith('.partial')) continue
      const match = /^(\d+)-\d+-([0-9a-f]+)\.jpg$/.exec(name)
      const cover = match ? await this.find(Number(match[1])) : null
      const current =
        cover !== null &&
        Math.floor((await fsp.stat(cover.path)).mtimeMs).toString(16) === match?.[2]
      if (current) continue
      await fsp.rm(path.join(this.#dir, 'thumbs', name), { force: true })
      swept++
    }
    if (swept > 0) this.#logger.info('deleted thumbnails of covers since replaced', { swept })
    return swept
  }

  /** A song's thumbnails, every size and revision. */
  async #dropThumbnails(songId: number): Promise<void> {
    for (const name of await this.#thumbnailNames()) {
      if (!name.startsWith(`${songId}-`)) continue
      await fsp.rm(path.join(this.#dir, 'thumbs', name), { force: true }).catch(() => undefined)
    }
  }

  async #thumbnailNames(): Promise<string[]> {
    try {
      return await fsp.readdir(path.join(this.#dir, 'thumbs'))
    } catch {
      // None made yet.
      return []
    }
  }

  /**
   * Download art from a URL (used for imports where yt-dlp gave a thumbnail).
   *
   * The URL is someone else's choice — a look-up's answer, a thumbnail, a
   * client's pick — so it is fetched from the open web only (`fetchPublic`):
   * never this machine, the home network or the tailnet.
   *
   * The ten seconds cover the whole thing, headers and body together: a host
   * that answers promptly and then trickles could otherwise hold this open
   * indefinitely, and whatever asked waits on this one song.
   * The size cap is for the same reason from the other direction: a cover is
   * tens of kilobytes, and nothing says the thing at the end of that URL is a
   * cover.
   */
  async saveFromUrl(songId: number, url: string): Promise<boolean> {
    const picture = await this.fetchFromUrl(url)
    return picture ? this.saveFetched(songId, picture) : false
  }

  /** The picture at `url`, fetched as `saveFromUrl` fetches one, or null when it did not come. */
  async fetchFromUrl(url: string): Promise<FetchedCover | null> {
    try {
      const file = await fetchPublic(
        url,
        { signal: AbortSignal.timeout(COVER_FETCH_TIMEOUT_MS), limit: MAX_COVER_BYTES },
        this.#allowed,
      )
      // Guard against a redirect to an HTML error page.
      if (!file?.data || file.data.length < MIN_COVER_BYTES) return null
      const extension = file.contentType.includes('png')
        ? '.png'
        : file.contentType.includes('webp')
          ? '.webp'
          : '.jpg'
      return { data: file.data, extension }
    } catch {
      return null
    }
  }

  /** Keep a picture `fetchFromUrl` gave as the song's cover; false when it would not go. */
  async saveFetched(songId: number, picture: FetchedCover): Promise<boolean> {
    return (await this.save(songId, picture.data, picture.extension)) === 'kept'
  }
}

/** A picture from the open web, and the extension its content type names. */
export interface FetchedCover {
  readonly data: Buffer
  readonly extension: string
}

async function isFile(file: string): Promise<boolean> {
  return fsp.access(file).then(
    () => true,
    () => false,
  )
}

const COVER_FETCH_TIMEOUT_MS = 10_000
const MIN_COVER_BYTES = 512
/** Cover art is tens of kilobytes; past this it is not cover art. */
const MAX_COVER_BYTES = 8 * 1024 * 1024
