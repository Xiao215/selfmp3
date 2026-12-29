import { afterEach, describe, expect, it, vi } from 'vitest'
import { Bucket, BucketError, type Fetch } from './bucket.js'
import { fromUtf8, utf8 } from './encoding.js'
import { APPLICATION_KEY, B2_HOST, BUCKET, FakeBucket, KEY_ID } from './fakeBucket.js'

const DAY = Date.UTC(2026, 9, 7, 12)

function makeBucket(
  fake: FakeBucket,
  overrides: {
    prefix?: string
    fetch?: Fetch
    now?: () => number
    signingKeys?: Map<string, ArrayBuffer>
  } = {},
) {
  const fetch: Fetch = overrides.fetch ?? ((url, init) => fake.handle(new Request(url, init)))
  return new Bucket(
    {
      endpoint: `https://${B2_HOST}`,
      region: 'us-west-004',
      bucket: BUCKET,
      prefix: overrides.prefix ?? 'selfmp3',
      keyId: KEY_ID,
      applicationKey: APPLICATION_KEY,
    },
    {
      fetch,
      now: overrides.now ?? (() => DAY),
      signingKeys: overrides.signingKeys ?? new Map(),
    },
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('signing keys', () => {
  it('derives the day’s key once, and aws4fetch takes it rather than deriving its own', async () => {
    const fake = new FakeBucket()
    fake.put('selfmp3/format.json', '{}')

    // HMACs made while signing, not while the fake checks the signature.
    let counting = true
    let hmacs = 0
    const sign = crypto.subtle.sign.bind(crypto.subtle)
    vi.spyOn(crypto.subtle, 'sign').mockImplementation((algorithm, key, data) => {
      const name = typeof algorithm === 'string' ? algorithm : algorithm.name
      if (counting && name === 'HMAC') hmacs += 1
      return sign(algorithm, key, data)
    })
    const fetch: Fetch = async (url, init) => {
      counting = false
      try {
        return await fake.handle(new Request(url, init))
      } finally {
        counting = true
      }
    }

    const bucket = makeBucket(fake, { fetch })

    // The first request derives the key (four HMACs) and signs (one more).
    expect(await bucket.read('format.json', 1024)).not.toBeNull()
    expect(hmacs).toBe(5)

    // The second, the same day, only signs. Five here means aws4fetch missed
    // the key it was handed and derived it again.
    hmacs = 0
    expect(await bucket.read('format.json', 1024)).not.toBeNull()
    expect(hmacs).toBe(1)

    expect(fake.requests).toHaveLength(2)
  })
})

describe('Bucket operations', () => {
  it('writes, reads, lists under prefix, and removes objects', async () => {
    const fake = new FakeBucket()
    const bucket = makeBucket(fake)

    await bucket.write('format.json', utf8('{"app":"self.mp3"}'), {
      contentType: 'application/json',
    })
    await bucket.write('audio/a.m4a', utf8('audio-bytes'), {
      contentType: 'audio/mp4',
      contentEncoding: 'identity',
    })

    const read = await bucket.read('format.json', 1024)
    expect(read && fromUtf8(read)).toBe('{"app":"self.mp3"}')
    expect(await bucket.read('missing.json', 1024)).toBeNull()

    // Respects read byte limit.
    const clipped = await bucket.read('format.json', 4)
    expect(clipped && fromUtf8(clipped)).toBe('{"ap')

    // List strips the account prefix and filters by sub-prefix.
    const listed = await bucket.list('audio/', null)
    expect(listed).toEqual({
      objects: [{ key: 'audio/a.m4a', size: 11 }],
      cursor: null,
    })

    // Remove deletes existing objects and is idempotent on missing objects.
    await bucket.remove('format.json')
    expect(await bucket.read('format.json', 1024)).toBeNull()
    await expect(bucket.remove('format.json')).resolves.toBeUndefined()
  })

  it('supports streamed uploads and rootless buckets (empty prefix)', async () => {
    const fake = new FakeBucket()
    const bucket = makeBucket(fake, { prefix: '' })
    const payload = utf8('streamed-content')
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload)
        controller.close()
      },
    })

    await bucket.write(
      'notes/hello.txt',
      { stream, length: payload.byteLength },
      {
        contentType: 'text/plain',
      },
    )
    const got = await bucket.read('notes/hello.txt', 1024)
    expect(got && fromUtf8(got)).toBe('streamed-content')
  })

  it('fetches objects with GET and HEAD (stripping body on HEAD) and returns null on 404', async () => {
    const fake = new FakeBucket()
    fake.put('selfmp3/audio/song.m4a', '0123456789', 'audio/mp4')
    const bucket = makeBucket(fake)

    const getRes = await bucket.fetchObject(
      'GET',
      'audio/song.m4a',
      new Headers({ range: 'bytes=2-5' }),
    )
    expect(getRes?.status).toBe(206)
    expect(await getRes?.text()).toBe('2345')

    const headRes = await bucket.fetchObject('HEAD', 'audio/song.m4a', new Headers())
    expect(headRes?.status).toBe(200)
    expect(headRes?.body).toBeNull()

    expect(await bucket.fetchObject('GET', 'audio/missing.m4a', new Headers())).toBeNull()
  })

  it('distinguishes NoSuchBucket 404 from missing object 404 and classifies network/cap errors', async () => {
    const fake = new FakeBucket()
    const noBucketXml =
      '<Error><Code>NoSuchBucket</Code><Message>The specified bucket does not exist</Message></Error>'
    const bucketMissing = makeBucket(fake, {
      fetch: async () => new Response(noBucketXml, { status: 404 }),
    })
    await expect(bucketMissing.read('format.json', 1024)).rejects.toMatchObject({
      name: 'BucketError',
      kind: 'missing',
    })
    await expect(bucketMissing.remove('format.json')).rejects.toMatchObject({ kind: 'missing' })

    const capXml =
      '<Error><Code>AccessDenied</Code><Message>download cap exceeded</Message></Error>'
    const capped = makeBucket(fake, {
      fetch: async () => new Response(capXml, { status: 403 }),
    })
    await expect(capped.read('format.json', 1024)).rejects.toBeInstanceOf(BucketError)

    const offline = makeBucket(fake, {
      fetch: async () => {
        throw new TypeError('network down')
      },
    })
    await expect(offline.list('', null)).rejects.toMatchObject({
      name: 'BucketError',
      kind: 'network',
    })
  })
})
