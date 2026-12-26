import { spawn } from 'node:child_process'
import fsp from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import {
  DAY_MS,
  isBilibiliUrl,
  isNeteaseUrl,
  isYouTubeUrl,
  LIVE_STREAM_REFUSAL,
  toProbedTrack,
  type ProbedTrack,
  type ToolStatus,
  type YtDlpJson,
} from '@selfmp3/shared'
import type { Logger } from '../logger.js'
import { BILIBILI_REFERER } from './bilibili.js'
import { BROWSER_USER_AGENT } from './fetching.js'
import { cookieArgs, explainCookieError, type YtCookieSettings } from './ytCookies.js'
import { isRateLimited, PERSON_MAY_BORROW, youtubeAddressOf } from '@selfmp3/shared'
import { RateLimitedError, type YtThrottleService } from './ytThrottle.js'

// Named here by everything that reads yt-dlp's tracks; the rules are shared's.
export { toProbedTrack, type ProbedTrack }

/**
 * A typed wrapper around the `yt-dlp` command line.
 *
 * Everything about running an external binary that can go wrong is handled
 * here in one place: it is never invoked through a shell (so a URL can never
 * be interpreted as a command), every call has a timeout, output is capped so
 * a runaway process cannot exhaust memory, and the child is killed if the
 * caller aborts.
 */

interface RunResult {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
  readonly timedOut: boolean
  /** True when output ran past the cap, so `stdout` is a prefix of what was said. */
  readonly truncated: boolean
}

/**
 * Caps on captured output, different for the two streams because they are put
 * to different uses. stderr is read by a human, and yt-dlp is extremely chatty
 * on failure, so a couple of megabytes is already more than anyone wants.
 * stdout is JSON that has to parse as a whole — a playlist cut off in the
 * middle is not a shorter playlist, it is a syntax error — and at roughly a
 * kilobyte a track, two megabytes gave up at about sixteen hundred of them.
 */
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024
const MAX_STDOUT_BYTES = 64 * 1024 * 1024
const DEFAULT_RUN_TIMEOUT_MS = 10 * 60_000
const VERSION_TIMEOUT_MS = 10_000
const PROBE_TIMEOUT_MS = 90_000
const FIND_AUDIO_TIMEOUT_MS = 60_000
const DOWNLOAD_TIMEOUT_MS = 20 * 60_000
const FFPROBE_TIMEOUT_MS = 30_000

interface RunOptions {
  readonly timeoutMs?: number
  readonly signal?: AbortSignal
  /**
   * Called for each line the command prints, from either stream. yt-dlp's
   * `[download] 42.1%` progress goes to stdout, and only warnings and errors
   * to stderr.
   */
  readonly onLine?: (line: string) => void
}

export function run(
  command: string,
  args: readonly string[],
  options: RunOptions = {},
): Promise<RunResult> {
  const { timeoutMs = DEFAULT_RUN_TIMEOUT_MS, signal, onLine } = options

  // Cancelled before it started: nothing is run at all. A process started
  // and killed at once had already asked — a child is quick enough to make
  // its request, or write a file, before the kill lands — and what was
  // cancelled before it began should not have reached YouTube.
  if (signal?.aborted === true) {
    return Promise.resolve({ code: -1, stdout: '', stderr: '', timedOut: false, truncated: false })
  }

  return new Promise<RunResult>(resolve => {
    // `shell: false` is the default and is load-bearing: it is what makes it
    // safe to pass a user-supplied URL as an argument.
    const child = spawn(command, [...args], { shell: false, windowsHide: true })

    let stdout = ''
    let stderr = ''
    let timedOut = false
    let truncated = false
    let settled = false

    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)

    const onAbort = (): void => {
      child.kill('SIGKILL')
    }
    // A cancel landing between two yt-dlp calls is caught above, before the
    // next one starts; one from now on kills it.
    signal?.addEventListener('abort', onAbort, { once: true })

    const finish = (result: Omit<RunResult, 'truncated'>): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve({ ...result, truncated })
    }

    const stdoutLines = lineSplitter(onLine)
    const stderrLines = lineSplitter(onLine)

    // Decoded by the streams, which hold back a character a chunk ends inside
    // of: decoded chunk by chunk, it came out as three replacement marks.
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (text: string) => {
      if (stdout.length < MAX_STDOUT_BYTES) stdout += text
      else truncated = true
      stdoutLines.push(text)
    })

    child.stderr.on('data', (text: string) => {
      if (stderr.length < MAX_OUTPUT_BYTES) stderr += text
      stderrLines.push(text)
    })

    child.on('error', error => {
      finish({ code: -1, stdout, stderr: stderr || error.message, timedOut })
    })

    child.on('close', code => {
      stdoutLines.flush()
      stderrLines.flush()
      finish({ code: code ?? -1, stdout, stderr, timedOut })
    })
  })
}

/** Whole lines out of a stream's chunks, however the chunks happen to split them. */
function lineSplitter(onLine: ((line: string) => void) | undefined): {
  push: (text: string) => void
  flush: () => void
} {
  let buffer = ''
  return {
    push: text => {
      if (!onLine) return
      buffer += text
      const lines = buffer.split(/\r?\n|\r/)
      buffer = lines.pop() ?? ''
      for (const line of lines) if (line.trim()) onLine(line)
    },
    flush: () => {
      if (onLine && buffer.trim()) onLine(buffer)
      buffer = ''
    },
  }
}

/** The last few lines of stderr — where yt-dlp puts the actual reason. */
function summarizeError(stderr: string, fallback: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map(line => line.trim())
    // A download's link line is no reason for anything, and its address is not for a person's eyes.
    .filter(
      line => line.length > 0 && !line.startsWith('[download]') && !line.startsWith(LINK_LINE),
    )

  const errorLine = lines.reverse().find(line => /^ERROR:/i.test(line))
  const message = errorLine ?? lines[0] ?? fallback
  return message.replace(/^ERROR:\s*/i, '').slice(0, 400) || fallback
}

/** `[download]  42.1% of 4.03MiB at ...` -> 42.1 */
export function parseProgress(line: string): number | null {
  const match = /\[download\]\s+(\d{1,3}(?:\.\d+)?)%/.exec(line)
  if (!match?.[1]) return null
  const value = Number(match[1])
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null
}

/**
 * Arguments every call to yt-dlp carries.
 *
 * `-4` is the load-bearing one. On a dual-stack connection yt-dlp prefers
 * IPv6, and Google rate-limits IPv6 by the whole prefix an ISP delegates
 * rather than by address — because a /64 hands out more addresses than the
 * entire IPv4 internet, so blocking one means nothing. One neighbour's abuse
 * is enough to put every address a home router can offer behind the
 * "Sign in to confirm you're not a bot" wall, while the same machine's IPv4
 * answers normally. That failure reads as a login problem and is not one, so
 * this pins every request to the address family that still has a reputation
 * worth anything.
 *
 * `--js-runtimes` hands yt-dlp the node this server is already running on.
 * YouTube's player has to be run to be read, and yt-dlp enables only deno for
 * that by default: on a machine without deno — the Docker image, which is
 * built on node and has it sitting right there — it reports no runtime at all,
 * warns that extraction without one is deprecated, and carries on in a mode
 * that is on its way out. The option adds to the list rather than replacing
 * it, so a Mac whose Homebrew yt-dlp brought deno keeps using that. The path is
 * spelled out because `node` need not be on the PATH of whatever started the
 * server, and this process is proof of where one is.
 */
const BASE_ARGS = ['-4', '--js-runtimes', `node:${process.execPath}`] as const

/**
 * The date a download's tags carry: when the song came out, not when it was
 * uploaded.
 *
 * `--embed-metadata` writes the upload date, and a label's catalogue goes up
 * years after its songs came out: 晴天 (2003) was uploaded in 2019, and every
 * song in the library read as 2014 or later. A YouTube Music track says
 * "Released on: 2003-07-29" in its description, which yt-dlp reads as
 * `release_date` (or only `release_year`); the later one wins. The patterns
 * want digits, so a missing field ("NA") sets nothing and the upload date
 * stays: a plain video has no other date.
 */
const RELEASE_DATE_ARGS = [
  '--parse-metadata',
  'release_year:(?P<meta_date>\\d{4})',
  '--parse-metadata',
  'release_date:(?P<meta_date>\\d{8})',
] as const

/**
 * How long a request someone is waiting on will sit for the budget before it
 * gives up and says so. Long enough to ride out ordinary pacing, short enough
 * that a fifteen minute pause is reported rather than endured.
 */
const INTERACTIVE_WAIT_MS = 30_000

/**
 * How old the installed yt-dlp is, in days.
 *
 * Its version *is* its release date — `2026.08.19`, and nightlies add a time
 * on the end — so nothing has to be fetched to know how far behind it has
 * fallen. Worth surfacing because an out-of-date yt-dlp is the most common
 * cause of downloads failing, and it fails in ways that look like anything but
 * that: a bot check, a 403, formats that are suddenly missing.
 *
 * `null` for a version string that is not a date, which is what a build from
 * source looks like; unknown is not the same as fine, so the caller decides.
 */
export function ytdlpAgeDays(version: string | null, now = new Date()): number | null {
  const match = /^(\d{4})\.(\d{2})\.(\d{2})/.exec(version?.trim() ?? '')
  if (!match) return null
  const [, year, month, day] = match
  const released = Date.UTC(Number(year), Number(month) - 1, Number(day))
  if (!Number.isFinite(released)) return null
  return Math.floor((now.getTime() - released) / DAY_MS)
}

/** Past this many days, yt-dlp is old enough to be the reason things fail. */
export const YTDLP_STALE_DAYS = 30

/** A track's audio as yt-dlp found it (`findAudio`). */
export interface FoundAudio {
  /** Good for hours, and only from this machine. */
  readonly url: string
  /** What a download of it would be named with: m4a, webm, mp3. */
  readonly ext: string
  /** The year a download writes into the file's tags, or null when it writes none. */
  readonly year: number | null
  /** Upstream request headers required to fetch `url` (e.g. bilibili's Referer). */
  readonly headers?: Readonly<Record<string, string>>
}

const TRACK_IE_KEYS = new Set(['Youtube', 'BiliBili', 'BilibiliAudio'])

/**
 * Whether one entry of a flat listing is a video or audio track.
 *
 * A search page, or an artist's, lists albums, playlists and channels beside
 * the songs: `YoutubeTab` entries at a `/browse/`, `/playlist` or channel
 * address, with no title of their own. Read as a track, one of those was
 * downloaded as a whole album into a single file — yt-dlp resumed the file for
 * each song and YouTube answered 416 — so only tracks count.
 */
export function isVideoEntry(entry: { ie_key?: string; url?: string }): boolean {
  if (entry.ie_key !== undefined && !TRACK_IE_KEYS.has(entry.ie_key)) return false
  return !/\/(browse\/|playlist\?|channel\/|c\/|user\/|@)/.test(entry.url ?? '')
}

/**
 * Whether a link is a request to YouTube, and so spends its budget
 * (ytThrottle.ts). A 网易云 or bilibili song is yt-dlp asking that site, which
 * YouTube never hears about: pacing it would only make it wait behind
 * YouTube's turns.
 */
export function asksYouTube(url: string): boolean {
  return isYouTubeUrl(url)
}

/**
 * Refuse a link to anywhere but YouTube, 网易云 or bilibili before yt-dlp is
 * run on it. Its generic extractor fetches any page it is given — this
 * server's own health check, or an address only the tailnet reaches — so a
 * link pasted into Import must not choose where the server goes.
 */
function onlyMusicSites(url: string): void {
  if (!isYouTubeUrl(url) && !isNeteaseUrl(url) && !isBilibiliUrl(url)) {
    throw new Error('only YouTube, 网易云音乐 and bilibili links can be read')
  }
}

/** The mark a download's line naming its link starts with (`YtDlpService.download`). */
const LINK_LINE = 'selfmp3-link '

/**
 * A download stops before it starts on a live stream or one still to come:
 * yt-dlp would record a live one until the timeout, holding the queue all
 * that time, and keep nothing. It exits with REJECTED when the filter says no.
 */
const NOT_LIVE = ['--break-match-filters', '!is_live & live_status!=is_upcoming'] as const
const REJECTED = 101

/**
 * How long the address YouTube last saw this server at is believed. A home
 * address changes rarely, and the next download or listen says it again.
 */
const ADDRESS_FRESH_MS = 6 * 60 * 60_000

export class YtDlpService {
  readonly #logger: Logger
  readonly #cookies: () => YtCookieSettings
  readonly #throttle: YtThrottleService
  #cachedStatus: ToolStatus | null = null
  /** Where YouTube last saw this server: the address it wrote into a link it gave (`youtubeAddressOf`). */
  #address: { address: string; at: number } | null = null

  /**
   * `cookies` is read on every call rather than once, so changing the cookie
   * settings takes effect on the next probe without a restart.
   *
   * `throttle` is spent by every call that reaches YouTube — a probe, a
   * preview and a download are the same request from the same address as far
   * as YouTube is concerned, so they come out of one budget.
   */
  constructor(logger: Logger, cookies: () => YtCookieSettings, throttle: YtThrottleService) {
    this.#logger = logger.child('yt-dlp')
    this.#cookies = cookies
    this.#throttle = throttle
  }

  /**
   * Where YouTube last saw this server, or null when it has not said for a
   * while. Every link yt-dlp is given names the address it was given to —
   * `-4`'s, so the IPv4 one — and a device that YouTube sees there too asks
   * from this server's budget (docs/features/client-download.md, "One address").
   */
  youtubeAddress(now = Date.now()): string | null {
    const known = this.#address
    return known && now - known.at < ADDRESS_FRESH_MS ? known.address : null
  }

  #noteLink(link: string): void {
    const address = youtubeAddressOf(link)
    if (address) this.#address = { address, at: Date.now() }
  }

  /**
   * Wait for the budget to allow one request.
   *
   * `maxWaitMs` is passed by the paths someone is waiting on in a browser;
   * the download queue passes none and waits as long as it takes.
   *
   * `waitOutPause: false` is the queue's, and the refusal it gets back is a
   * `RateLimitedError` rather than the message above: nothing is wrong with
   * the song, and the queue puts it back exactly as it would a refusal that
   * came from YouTube itself. The budget was cut when the refusal landed, so
   * there is nothing more to charge this job for having arrived just after it.
   */
  async #pace(options: {
    signal?: AbortSignal
    maxWaitMs?: number
    waitOutPause?: boolean
  }): Promise<void> {
    // A person's paths may borrow a token the bucket does not have yet
    // (PERSON_MAY_BORROW); the queue's paths wait for a real one.
    const borrow = options.waitOutPause === false ? 0 : PERSON_MAY_BORROW
    const took = await this.#throttle.take({ ...options, borrow })
    if (took) return
    if (options.waitOutPause === false && this.#throttle.status().pausedUntil !== null) {
      throw new RateLimitedError(
        'YouTube refused this address for rate a moment ago; waiting the pause out.',
      )
    }
    const seconds = Math.ceil(this.#throttle.waitMs() / 1000)
    throw new Error(
      `Pacing requests to YouTube so this address does not get blocked — ` +
        `try again in ${seconds < 60 ? `${seconds}s` : `${Math.ceil(seconds / 60)} min`}.`,
    )
  }

  /**
   * The cookie arguments for the current settings.
   *
   * A missing cookies.txt is checked here because yt-dlp itself does not
   * complain about one — it silently runs signed-out, which is exactly the
   * confusing failure this setting exists to prevent.
   */
  async #cookieArgs(): Promise<string[]> {
    const settings = this.#cookies()
    if (settings.ytCookieSource === 'file' && settings.ytCookieFile.trim()) {
      const file = settings.ytCookieFile.trim()
      const readable = await fsp.access(file, fsConstants.R_OK).then(
        () => true,
        () => false,
      )
      if (!readable) {
        throw new Error(this.#explain(`[Errno 2] No such file or directory: '${file}'`))
      }
    }
    return cookieArgs(settings)
  }

  #explain(message: string): string {
    return explainCookieError(message, this.#cookies())
  }

  /**
   * The error for a run that failed, and the consequence if it was a rate
   * limit.
   *
   * yt-dlp's own words decide which it is, before they are rewritten for a
   * person — the rewritten text no longer says "bot" or "429", and looking for
   * those after the fact is how a rate limit came to be treated as a broken
   * song. The budget is cut here rather than by whoever called, so a block met
   * while previewing a track or pasting a link counts the same as one met by
   * the download queue: YouTube does not care which of them asked.
   */
  #failure(url: string, raw: string): Error {
    // yt-dlp's own words ride along as the cause, for the log: the app's row
    // says the reason in a few plain words, and whoever runs the server reads both.
    if (!asksYouTube(url) || !isRateLimited(raw)) {
      return new Error(this.#explain(raw), { cause: raw })
    }
    this.#throttle.penalize()
    this.#logger.warn('YouTube is rate-limiting this address; pausing requests', { raw })
    return new RateLimitedError(this.#explain(raw))
  }

  /** Whether yt-dlp and ffmpeg are installed. Cached after the first success. */
  async status(force = false): Promise<ToolStatus> {
    if (this.#cachedStatus && !force) return this.#cachedStatus

    const [ytdlp, ffmpeg] = await Promise.all([
      run('yt-dlp', ['--version'], { timeoutMs: VERSION_TIMEOUT_MS }),
      run('ffmpeg', ['-version'], { timeoutMs: VERSION_TIMEOUT_MS }),
    ])

    const status: ToolStatus = {
      ytdlp: ytdlp.code === 0,
      ffmpeg: ffmpeg.code === 0,
      ytdlpVersion: ytdlp.code === 0 ? (ytdlp.stdout.trim().split(/\s+/)[0] ?? null) : null,
    }

    // Only cache a working state: if the tool is missing, the user may be
    // installing it right now and should not have to restart the server.
    if (status.ytdlp) this.#cachedStatus = status
    return status
  }

  /**
   * Read metadata without downloading. Handles single videos and playlists.
   *
   * `--flat-playlist` keeps a 200-track playlist from taking two minutes to
   * resolve; the per-track detail is filled in at download time anyway.
   */
  async probe(
    url: string,
    signal?: AbortSignal,
    /**
     * `patient` is for the download queue, which would rather wait for the
     * budget than fail. Signed out, a request's worth takes 48 seconds to come
     * back, so the wait a person will sit through would fail the queue's own
     * jobs for nothing more than having been paced. It waits out an empty
     * bucket, not a rate-limit pause: see `#pace`. `paid` is a queue job's
     * first request, whose turn the queue already took when it claimed the job
     * (ImportQueueService's drain), so it goes at once.
     */
    wait: 'interactive' | 'patient' | 'paid' = 'interactive',
  ): Promise<{ kind: 'single' | 'playlist'; playlistTitle: string | null; tracks: ProbedTrack[] }> {
    onlyMusicSites(url)
    if (wait !== 'paid' && asksYouTube(url)) {
      await this.#pace({
        ...(signal ? { signal } : {}),
        ...(wait === 'interactive' ? { maxWaitMs: INTERACTIVE_WAIT_MS } : { waitOutPause: false }),
      })
    }
    const result = await run(
      'yt-dlp',
      [
        ...BASE_ARGS,
        '--dump-single-json',
        '--flat-playlist',
        '--no-warnings',
        ...(await this.#cookieArgs()),
        '--',
        url,
      ],
      { timeoutMs: PROBE_TIMEOUT_MS, ...(signal ? { signal } : {}) },
    )

    if (result.code !== 0) {
      throw this.#failure(url, summarizeError(result.stderr, 'could not read that link'))
    }

    let parsed: YtDlpJson
    try {
      parsed = JSON.parse(result.stdout) as YtDlpJson
    } catch {
      // Say which of the two it was. A very long playlist runs past the cap on
      // captured output, and "unreadable" sends you looking for the wrong thing.
      throw new Error(
        result.truncated
          ? 'that playlist is too long to read in one go — try importing it in parts'
          : 'yt-dlp returned something unreadable',
      )
    }

    if (parsed._type === 'playlist' && Array.isArray(parsed.entries)) {
      const tracks = parsed.entries
        .filter((entry): entry is YtDlpJson => entry != null && isVideoEntry(entry))
        .map(entry => toProbedTrack(entry, url))
        .filter(track => track.url.length > 0)
      return {
        kind: 'playlist',
        playlistTitle: parsed.playlist_title ?? parsed.title ?? null,
        tracks,
      }
    }

    return { kind: 'single', playlistTitle: null, tracks: [toProbedTrack(parsed, url)] }
  }

  /**
   * Where a track's audio is, for listening before importing it, and what a
   * download of it would have written into the file.
   *
   * m4a first, as for downloads, and here for a second reason: Safari cannot
   * play webm. YouTube only honours the link from the machine that asked for
   * it, and for a few hours — long enough for an import soon after to fetch
   * the same file instead of asking again (importQueue.ts).
   *
   * Not paced: someone pressed play and is listening for it, and the lookup
   * alone is seconds on a Pi. It takes nothing from the budget either, so a
   * review listened through does not hold up the downloads that follow. A
   * refusal still cuts the budget (`#failure`): YouTube does not care which
   * of them asked.
   */
  async findAudio(url: string, signal?: AbortSignal): Promise<FoundAudio> {
    onlyMusicSites(url)
    const result = await run(
      'yt-dlp',
      [
        ...BASE_ARGS,
        '--format',
        'bestaudio[ext=m4a]/bestaudio',
        // The date is the one RELEASE_DATE_ARGS leaves in a download's tags.
        '--print',
        '%(ext)s\t%(release_date,release_year,upload_date|)s\t%(urls)s',
        '--no-playlist',
        '--no-warnings',
        ...(await this.#cookieArgs()),
        '--',
        url,
      ],
      { timeoutMs: FIND_AUDIO_TIMEOUT_MS, ...(signal ? { signal } : {}) },
    )
    if (result.code !== 0) {
      throw this.#failure(url, summarizeError(result.stderr, 'could not read that link'))
    }
    const found = result.stdout
      .split('\n')
      .map(line => line.trim().split('\t'))
      .find(([, , link]) => link !== undefined && /^https?:\/\//.test(link))
    if (!found) throw new Error('yt-dlp found no audio for that link')
    const [ext = '', date = '', link = ''] = found
    this.#noteLink(link)
    const year = /^\d{4}/.exec(date)?.[0]
    const headers = isBilibiliUrl(url)
      ? { Referer: BILIBILI_REFERER, 'User-Agent': BROWSER_USER_AGENT }
      : undefined
    return {
      url: link,
      ext: ext || 'm4a',
      year: year ? Number(year) : null,
      ...(headers ? { headers } : {}),
    }
  }

  /**
   * Download the best available audio to `outputTemplate`.
   *
   * Format preference is m4a first: it is what YouTube Music serves natively,
   * so it can be saved without re-encoding, which is both faster and lossless
   * relative to the source.
   */
  async download(input: {
    url: string
    outputTemplate: string
    hasFfmpeg: boolean
    signal?: AbortSignal
    onProgress?: (percent: number) => void
    /** Its turn was taken already: the queue takes one as it claims a job. */
    paid?: boolean
  }): Promise<void> {
    onlyMusicSites(input.url)
    if (!input.paid && asksYouTube(input.url)) {
      await this.#pace({ ...(input.signal ? { signal: input.signal } : {}), waitOutPause: false })
    }
    const args = [
      ...BASE_ARGS,
      '--format',
      'bestaudio[ext=m4a]/bestaudio[ext=webm]/bestaudio/best',
      '--no-playlist',
      ...NOT_LIVE,
      '--no-warnings',
      '--newline',
      '--no-part',
      '--retries',
      '3',
      '--fragment-retries',
      '3',
      // The link it downloads from, for the address in it (`youtubeAddress`).
      // Printing quiets the rest, so the progress is asked for by name.
      '--print',
      `before_dl:${LINK_LINE}%(urls)s`,
      '--progress',
      '--output',
      input.outputTemplate,
    ]

    // Embedding tags and thumbnails needs ffmpeg; skip cleanly without it.
    if (input.hasFfmpeg) {
      args.push('--embed-metadata', '--embed-thumbnail', ...RELEASE_DATE_ARGS)
    }

    args.push(...(await this.#cookieArgs()), '--', input.url)

    const result = await run('yt-dlp', args, {
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      ...(input.signal ? { signal: input.signal } : {}),
      onLine: (line: string) => {
        if (line.startsWith(LINK_LINE)) {
          this.#noteLink(line.slice(LINK_LINE.length).trim())
          return
        }
        const percent = parseProgress(line)
        if (percent !== null) input.onProgress?.(percent)
      },
    })

    if (result.timedOut) throw new Error('download timed out')
    if (result.code === REJECTED) throw new Error(LIVE_STREAM_REFUSAL)
    if (result.code !== 0) {
      throw this.#failure(
        input.url,
        summarizeError(result.stderr + result.stdout, 'download failed'),
      )
    }

    this.#logger.debug('download finished', { url: input.url })
  }

  /** Exact duration of a local file, for matching lyrics to the right version. */
  async probeDuration(absolutePath: string): Promise<number> {
    const result = await run(
      'ffprobe',
      ['-v', 'quiet', '-show_entries', 'format=duration', '-of', 'csv=p=0', absolutePath],
      { timeoutMs: FFPROBE_TIMEOUT_MS },
    )
    if (result.code !== 0) return 0
    const value = Number.parseFloat(result.stdout.trim())
    return Number.isFinite(value) ? value : 0
  }
}
