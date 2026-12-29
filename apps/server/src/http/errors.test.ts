import { once } from 'node:events'
import type { AddressInfo } from 'node:net'
import Database from 'better-sqlite3'
import express from 'express'
import { describe, expect, it, vi } from 'vitest'
import { API_ERROR } from '@selfmp3/shared'
import { createLogger, type Logger } from '../logger.js'
import { errorHandler, HttpError, notFoundHandler } from './errors.js'

async function withServer(
  setup: (app: express.Express) => void,
  run: (origin: string) => Promise<void>,
): Promise<void> {
  const app = express()
  setup(app)
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await run(origin)
  } finally {
    server.close()
  }
}

describe('errorHandler', () => {
  /** The level each thrown error's own line was at, beside the request line. */
  async function levelsOf(errors: readonly HttpError[]): Promise<string[]> {
    const logger: Logger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      child: () => logger,
    }
    await withServer(
      app => {
        errors.forEach((error, n) =>
          app.get(`/${n}`, () => {
            throw error
          }),
        )
        app.use(errorHandler(logger))
      },
      async origin => {
        for (const [n] of errors.entries()) await (await fetch(`${origin}/${n}`)).arrayBuffer()
      },
    )
    return errors.map(
      error =>
        (['debug', 'info', 'warn', 'error'] as const).find(level =>
          vi.mocked(logger[level]).mock.calls.some(([message]) => message === error.message),
        ) ?? 'none',
    )
  }

  it('keeps warn for a refusal, and puts an expected miss at debug', async () => {
    expect(
      await levelsOf([
        HttpError.notFound('no lyrics for this track'),
        new HttpError(404, 'this song has not been analysed yet', 'not-analysed'),
        HttpError.badRequest('that is not a song id'),
        HttpError.forbidden('that request came from another site'),
        HttpError.conflict('not connected to a bucket'),
        new HttpError(502, 'the model did not answer', 'unreachable'),
      ]),
    ).toEqual(['debug', 'debug', 'warn', 'warn', 'warn', 'error'])
  })

  it('answers a body the sender got wrong with the 4xx its error carries', async () => {
    await withServer(
      app => {
        app.use(express.json({ limit: '10b' }))
        app.post('/', () => {
          throw new Error('a body was read')
        })
        app.get('/status-code', () => {
          throw Object.assign(new Error('only a statusCode'), { statusCode: 415 })
        })
        app.get('/server-side', () => {
          throw Object.assign(new Error('a 5xx on the error'), { statusCode: 503 })
        })
        app.use(errorHandler(createLogger('silent')))
      },
      async origin => {
        const post = (body: string) =>
          fetch(origin, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
        const answers = [
          await post('{not json'),
          await post(JSON.stringify({ name: 'far more than ten bytes' })),
          await fetch(`${origin}/status-code`),
          await fetch(`${origin}/server-side`),
        ]
        expect(answers.map(answer => answer.status)).toEqual([400, 413, 415, 500])
        const codes = await Promise.all(
          answers.map(async answer => ((await answer.json()) as { code: string }).code),
        )
        expect(codes).toEqual(['bad_request', 'bad_request', 'bad_request', 'internal'])
      },
    )
  })

  it('formats HttpError details, SQLITE_FULL (507), SQLITE_BUSY (503 + Retry-After), and 404 fallback', async () => {
    await withServer(
      app => {
        app.get('/details', () => {
          throw HttpError.unprocessable('bad fields', [{ path: 'name' }])
        })
        app.get('/full', () => {
          throw new Database.SqliteError('database or disk is full', 'SQLITE_FULL')
        })
        app.get('/busy', () => {
          throw new Database.SqliteError('database is locked', 'SQLITE_BUSY_SNAPSHOT')
        })
        app.get('/boom', () => {
          throw new Error('unexpected crash')
        })
        app.use(notFoundHandler)
        app.use(errorHandler(createLogger('silent')))
      },
      async origin => {
        const details = await fetch(`${origin}/details`)
        expect(details.status).toBe(422)
        expect(await details.json()).toEqual({
          error: 'bad fields',
          code: 'unprocessable',
          details: [{ path: 'name' }],
        })

        const full = await fetch(`${origin}/full`)
        expect(full.status).toBe(507)
        expect(await full.json()).toMatchObject({ code: API_ERROR.diskFull })

        const busy = await fetch(`${origin}/busy`)
        expect(busy.status).toBe(503)
        expect(busy.headers.get('retry-after')).toBe('2')
        expect(await busy.json()).toMatchObject({ code: API_ERROR.databaseBusy })

        const boom = await fetch(`${origin}/boom`)
        expect(boom.status).toBe(500)
        expect(await boom.json()).toEqual({ error: 'internal error', code: 'internal' })

        const missing = await fetch(`${origin}/no-such-route`)
        expect(missing.status).toBe(404)
        expect(await missing.json()).toEqual({ error: 'no such endpoint', code: 'not_found' })
      },
    )
  })
})
