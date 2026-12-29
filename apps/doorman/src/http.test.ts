import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { DOORMAN_ERROR, DoormanError } from '@selfmp3/shared'
import {
  badRequest,
  errorResponse,
  forbidden,
  json,
  methodNotAllowed,
  noContent,
  notFound,
  notSetUp,
  readBytes,
  readJson,
  redirect,
  unauthorized,
  unprocessable,
} from './http.js'

describe('doorman http helpers', () => {
  it('builds consistent error responses and status helpers', async () => {
    expect(badRequest('bad')).toMatchObject({ status: 400, code: DOORMAN_ERROR.badRequest })
    expect(unauthorized()).toMatchObject({ status: 401, code: DOORMAN_ERROR.unauthorized })
    expect(forbidden('no')).toMatchObject({ status: 403, code: DOORMAN_ERROR.forbidden })
    expect(notFound()).toMatchObject({ status: 404, code: DOORMAN_ERROR.notFound })
    expect(unprocessable('invalid')).toMatchObject({
      status: 422,
      code: DOORMAN_ERROR.unprocessable,
    })
    expect(notSetUp('missing')).toMatchObject({ status: 500, code: DOORMAN_ERROR.notSetUp })

    const res = errorResponse(badRequest('bad input'))
    expect(res.status).toBe(400)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(await res.json()).toEqual({ error: 'bad input', code: DOORMAN_ERROR.badRequest })
  })

  it('formats 405 Allow header, 302 no-referrer redirect, 204 no-content, and JSON responses', async () => {
    const mna = methodNotAllowed(['GET', 'POST', 'DELETE'])
    expect(mna.status).toBe(405)
    expect(mna.headers.get('allow')).toBe('GET, POST, DELETE')
    expect(await mna.json()).toEqual({
      error: 'use GET, POST or DELETE',
      code: DOORMAN_ERROR.methodNotAllowed,
    })

    const redir = redirect('https://app.example/welcome')
    expect(redir.status).toBe(302)
    expect(redir.headers.get('location')).toBe('https://app.example/welcome')
    expect(redir.headers.get('referrer-policy')).toBe('no-referrer')
    expect(redir.headers.get('cache-control')).toBe('no-store')

    expect(noContent().status).toBe(204)
    const ok = json({ ok: true }, 201)
    expect(ok.status).toBe(201)
    expect(await ok.json()).toEqual({ ok: true })
  })

  it('enforces content-type, byte limits, valid JSON, and schema validation in readJson', async () => {
    const schema = z.object({ name: z.string().min(1) })
    const makeReq = (body: string, contentType = 'application/json; charset=utf-8') =>
      new Request('https://doorman.test/x', {
        method: 'POST',
        headers: contentType ? { 'content-type': contentType } : {},
        body,
      })

    expect(await readJson(makeReq('{"name":"Xiao"}'), schema)).toEqual({ name: 'Xiao' })

    await expect(readJson(makeReq('{"name":"Xiao"}', 'text/plain'), schema)).rejects.toMatchObject({
      status: 415,
      code: DOORMAN_ERROR.unsupportedMediaType,
    })
    await expect(readJson(makeReq('{"name":"1234567890"}'), schema, 10)).rejects.toMatchObject({
      status: 413,
      code: DOORMAN_ERROR.tooLarge,
    })
    await expect(readJson(makeReq('{not json'), schema)).rejects.toMatchObject({
      status: 400,
      code: DOORMAN_ERROR.badRequest,
    })
    await expect(readJson(makeReq('{"name":""}'), schema)).rejects.toBeInstanceOf(DoormanError)
  })

  it('reads streams up to a byte cap and cancels the rest cleanly', async () => {
    let cancelled = false
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(new Uint8Array([1, 2, 3, 4]))
      },
      cancel() {
        cancelled = true
      },
    })
    const bytes = await readBytes(stream, 6)
    expect([...bytes]).toEqual([1, 2, 3, 4, 1, 2])
    expect(cancelled).toBe(true)
    expect(await readBytes(null, 10)).toEqual(new Uint8Array(0))
  })
})
