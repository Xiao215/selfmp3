import { describe, expect, it, vi } from 'vitest'
import { DoormanError, doormanRequest, refusalOf, type DoormanResponse } from './doormanClient.js'
import { DOORMAN_ERROR } from './doormanWire.js'

function response(status: number, body = ''): DoormanResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body),
  }
}

describe('DoormanError', () => {
  it('classifies gone and unanswered states accurately', () => {
    expect(new DoormanError(410, DOORMAN_ERROR.unexpected, 'gone').gone).toBe(true)
    expect(new DoormanError(404, DOORMAN_ERROR.unexpected, 'missing').gone).toBe(true)
    expect(new DoormanError(403, DOORMAN_ERROR.roomLeft, 'left').gone).toBe(true)
    expect(new DoormanError(403, DOORMAN_ERROR.unexpected, 'nope').gone).toBe(false)

    expect(new DoormanError(0, DOORMAN_ERROR.unreachable, 'offline').unanswered).toBe(true)
    expect(new DoormanError(502, DOORMAN_ERROR.bucketUnreachable, 'bad gw').unanswered).toBe(true)
    expect(new DoormanError(401, DOORMAN_ERROR.unauthorized, 'auth').unanswered).toBe(false)
  })
})

describe('doormanRequest', () => {
  it('refuses with no_doorman when given an empty base URL', async () => {
    const fetch = vi.fn()
    const request = doormanRequest('', fetch)
    await expect(request('/v1/me')).rejects.toMatchObject({
      status: 0,
      code: DOORMAN_ERROR.noDoorman,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('strips trailing slashes, sends bearer auth, JSON body, binary body, and allowStatus', async () => {
    const fetch = vi.fn(async () => response(200, '{"ok":true}'))
    const request = doormanRequest('https://doorman.test///', fetch)

    await request('/v1/rooms', {
      method: 'POST',
      token: 'tok-123',
      json: { name: 'Lounge' },
      headers: { 'x-extra': '1' },
    })
    expect(fetch).toHaveBeenCalledWith('https://doorman.test/v1/rooms', {
      method: 'POST',
      headers: {
        'x-extra': '1',
        authorization: 'Bearer tok-123',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ name: 'Lounge' }),
    })

    // Binary body omits content-type/content-length injection.
    const bytes = new Uint8Array([1, 2, 3])
    await request('/v1/files/a', { method: 'PUT', body: bytes })
    expect(fetch).toHaveBeenLastCalledWith('https://doorman.test/v1/files/a', {
      method: 'PUT',
      headers: {},
      body: bytes,
    })

    // allowStatus returns a non-2xx answer without throwing.
    fetch.mockResolvedValueOnce(response(404, 'not found'))
    const res = await request('/v1/files/missing', { allowStatus: [404] })
    expect(res.status).toBe(404)
  })

  it('wraps network errors with status 0, unreachable code, and unwraps Error.cause', async () => {
    const cause = new Error('The session has been destroyed')
    const wrapped = new TypeError('fetch failed', { cause })
    const fetch = vi.fn(async () => {
      throw wrapped
    })
    const request = doormanRequest('https://doorman.test', fetch)

    await expect(request('/v1/me')).rejects.toMatchObject({
      status: 0,
      code: DOORMAN_ERROR.unreachable,
      message: 'The session has been destroyed',
      cause: wrapped,
    })

    // Non-Error throws still produce a clean message.
    fetch.mockRejectedValueOnce('socket closed')
    await expect(request('/v1/me')).rejects.toMatchObject({
      status: 0,
      code: DOORMAN_ERROR.unreachable,
      message: 'socket closed',
    })
  })

  it('parses doorman JSON refusals, falls back to unexpected for unknown codes, and handles plain/empty bodies', async () => {
    const known = await refusalOf(
      response(401, JSON.stringify({ code: DOORMAN_ERROR.unauthorized, error: 'Sign in again' })),
    )
    expect(known).toMatchObject({
      status: 401,
      code: DOORMAN_ERROR.unauthorized,
      message: 'Sign in again',
    })

    const futureCode = await refusalOf(
      response(409, JSON.stringify({ code: 'some_future_code', error: 'Future refusal' })),
    )
    expect(futureCode).toMatchObject({
      status: 409,
      code: DOORMAN_ERROR.unexpected,
      message: 'Future refusal',
    })

    const plain = await refusalOf(response(502, 'Bad Gateway'))
    expect(plain).toMatchObject({
      status: 502,
      code: DOORMAN_ERROR.unexpected,
      message: 'the doorman answered 502: Bad Gateway',
    })

    const empty = await refusalOf(response(500, ''))
    expect(empty).toMatchObject({
      status: 500,
      code: DOORMAN_ERROR.unexpected,
      message: 'the doorman answered 500',
    })
  })
})
