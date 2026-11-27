import { describe, expect, it } from 'vitest'
import { z } from 'zod/v4'
import { createLogger, type Logger } from '../logger.js'
import { Gate } from '../util/gate.js'
import { endpointLlm } from './fixtures/library.js'
import {
  asksForText,
  jsonSchemaOf,
  LlmError,
  openAiCompatible,
  parseReply,
  Remembered,
  tool,
} from './llm.js'

const logger = createLogger('silent')
const Answer = z.object({ n: z.number().int(), why: z.string() })

const settings = {
  baseUrl: 'http://127.0.0.1:8787/v1/',
  apiKey: 'k',
  models: { fast: 'haiku', smart: 'sonnet' },
  timeoutMs: 1000,
}

function reply(content: string, status = 200): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status })
}

function fakeFetch(...responses: Response[]) {
  const calls: { url: string; body: Record<string, unknown>; headers: Record<string, string> }[] =
    []
  // What was let go, as cli-bridge's DELETE /v1/paused_runs/<id>, in order among the requests.
  const released: { url: string; after: number; headers: Record<string, string> }[] = []
  const fetch = async (url: string, init?: RequestInit): Promise<Response> => {
    if (init?.method === 'DELETE') {
      released.push({
        url,
        after: calls.length,
        headers: init.headers as Record<string, string>,
      })
      return new Response(null, { status: 204 })
    }
    calls.push({
      url,
      body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      headers: init?.headers as Record<string, string>,
    })
    const next = responses.shift()
    if (!next) throw new Error('no more responses')
    return next
  }
  return { fetch, calls, released }
}

const request = {
  task: 'test-task',
  tier: 'fast' as const,
  system: 'sys',
  prompt: 'hi',
  schema: Answer,
}

describe('openAiCompatible', () => {
  it('asks for the tier’s model with the schema, and returns the checked answer', async () => {
    const { fetch, calls } = fakeFetch(reply('{"n": 2, "why": "calm"}'))
    const llm = openAiCompatible(settings, { fetch, logger })

    const { value } = await llm.generate(request)

    expect(value).toEqual({ n: 2, why: 'calm' })
    expect(calls[0]!.url).toBe('http://127.0.0.1:8787/v1/chat/completions')
    expect(calls[0]!.headers['Authorization']).toBe('Bearer k')
    expect(calls[0]!.body['model']).toBe('haiku')
    expect(calls[0]!.body['response_format']).toEqual({
      type: 'json_schema',
      json_schema: { name: 'test-task', strict: true, schema: jsonSchemaOf(Answer) },
    })
  })

  it('stops when nobody waits: the call in flight is dropped, and none is made after', async () => {
    const waiting = new AbortController()
    let seen: AbortSignal | undefined
    // A model that answers only when its call is aborted, the way a slow one hangs.
    const fetch = (_url: string, init?: RequestInit): Promise<Response> => {
      seen = init?.signal ?? undefined
      return new Promise((_resolve, reject) =>
        seen!.addEventListener('abort', () => reject(new Error('aborted'))),
      )
    }
    const llm = openAiCompatible(settings, { fetch, logger })
    const asked = llm.generate({ ...request, signal: waiting.signal })
    waiting.abort()
    await expect(asked).rejects.toMatchObject({ kind: 'stopped' })
    expect(seen?.aborted).toBe(true)

    const { fetch: never, calls } = fakeFetch()
    await expect(
      openAiCompatible(settings, { fetch: never, logger }).generate({
        ...request,
        signal: waiting.signal,
      }),
    ).rejects.toMatchObject({ kind: 'stopped' })
    expect(calls).toHaveLength(0)
  })

  it('reads a reply wrapped in a code fence', async () => {
    const { fetch } = fakeFetch(reply('```json\n{"n": 1, "why": "x"}\n```'))
    const { value } = await openAiCompatible(settings, { fetch, logger }).generate(request)
    expect(value.n).toBe(1)
  })

  it('sends a reply that does not fit back once, with what was wrong', async () => {
    const { fetch, calls } = fakeFetch(reply('{"n": "two"}'), reply('{"n": 2, "why": "fixed"}'))
    const { value } = await openAiCompatible(settings, { fetch, logger }).generate(request)

    expect(value).toEqual({ n: 2, why: 'fixed' })
    const repair = (calls[1]!.body['messages'] as { role: string; content: string }[]).at(-1)!
    expect(repair.role).toBe('user')
    expect(repair.content).toMatch(/does not match/)
  })

  it('says what its check found once, then takes the mended answer as it is', async () => {
    const { fetch, calls } = fakeFetch(
      reply('{"n": 1, "why": "first"}'),
      reply('{"n": 1, "why": "still one"}'),
    )
    const checked: number[] = []
    const { value } = await openAiCompatible(settings, { fetch, logger }).generate({
      ...request,
      check: answer => {
        checked.push(answer.n)
        return Promise.resolve(answer.n === 1 ? 'Say two, not one.' : null)
      },
    })

    expect(value).toEqual({ n: 1, why: 'still one' })
    expect(checked).toEqual([1])
    const mend = (calls[1]!.body['messages'] as { role: string; content: string }[]).at(-1)!
    expect(mend).toEqual({ role: 'user', content: 'Say two, not one.' })
  })

  it('does not check again an answer an ending tool gave, which checked it as it ran', async () => {
    const { fetch } = fakeFetch(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'a',
                    type: 'function',
                    function: { name: 'answer', arguments: '{"n": 3, "why": "done"}' },
                  },
                ],
              },
            },
          ],
        }),
      ),
    )
    const answer = tool({
      name: 'answer',
      description: 'Answer',
      parameters: Answer,
      ends: true,
      run: args => args,
    })
    let checks = 0
    const { value } = await openAiCompatible(settings, { fetch, logger }).generate({
      ...request,
      tools: [answer],
      check: () => {
        checks++
        return Promise.resolve('never')
      },
    })
    expect(value).toEqual({ n: 3, why: 'done' })
    expect(checks).toBe(0)
  })

  describe('with a tool that answers', () => {
    const answering = tool({
      name: 'answer',
      description: 'Answer',
      parameters: Answer,
      ends: true,
      run: args => args,
    })
    const calling = (args: string) =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  { id: 'a', type: 'function', function: { name: 'answer', arguments: args } },
                ],
              },
            },
          ],
        }),
      )
    type Sent = { role: string; content: string }[]

    it('asks for no JSON while it may call: the call is the one way to answer', async () => {
      const { fetch, calls } = fakeFetch(calling('{"n": 1, "why": "called"}'))
      await openAiCompatible(settings, { fetch, logger }).generate({
        ...request,
        json: 'text',
        tools: [answering],
      })
      expect(calls[0]!.body).not.toHaveProperty('response_format')
      expect((calls[0]!.body['messages'] as Sent)[0]!.content).toBe('sys')
    })

    it('tells it once to call when it answers in words, then takes the tools away', async () => {
      const { fetch, calls } = fakeFetch(
        reply('Here it is.'),
        reply('Still words.'),
        reply('{"n": 2, "why": "as JSON"}'),
      )
      const { value } = await openAiCompatible(settings, { fetch, logger }).generate({
        ...request,
        json: 'text',
        tools: [answering],
      })
      expect(value).toEqual({ n: 2, why: 'as JSON' })
      const told = (calls[1]!.body['messages'] as Sent).at(-1)!
      expect(told.content).toBe(
        'Answer by calling answer: words written instead of a call never reach them.',
      )
      const closing = calls[2]!.body
      expect(closing['tool_choice']).toBe('none')
      expect(closing['response_format']).toEqual({ type: 'json_object' })
      expect((closing['messages'] as Sent).at(-1)!.content).toContain(
        'Reply with the arguments answer takes, as one JSON object',
      )
      expect((closing['messages'] as Sent).at(-1)!.content).toContain('JSON Schema ("test-task")')
    })

    it('asks for its arguments as JSON once its rounds are spent', async () => {
      const looked = tool({ name: 'look', description: 'Look', parameters: Answer, run: () => 1 })
      const { fetch, calls } = fakeFetch(
        new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content: null,
                  tool_calls: [
                    {
                      id: 'l',
                      type: 'function',
                      function: { name: 'look', arguments: '{"n": 1, "why": "x"}' },
                    },
                  ],
                },
              },
            ],
          }),
        ),
        reply('{"n": 4, "why": "with what it has"}'),
      )
      const { value } = await openAiCompatible(settings, { fetch, logger }).generate({
        ...request,
        json: 'text',
        tools: [looked, answering],
        maxRounds: 1,
      })
      expect(value).toEqual({ n: 4, why: 'with what it has' })
      expect((calls[1]!.body['messages'] as Sent).at(-1)!.content).toContain('No more tools')
    })
  })

  it('gives up after a second reply that does not fit', async () => {
    const { fetch } = fakeFetch(reply('not json'), reply('{"n": 1}'))
    await expect(
      openAiCompatible(settings, { fetch, logger }).generate(request),
    ).rejects.toMatchObject({
      kind: 'invalid',
    })
  })

  it('says what kind of failure it was', async () => {
    const busy = openAiCompatible(settings, {
      fetch: fakeFetch(new Response('limit', { status: 429 })).fetch,
      logger,
    })
    await expect(busy.generate(request)).rejects.toMatchObject({ kind: 'busy' })

    const refused = openAiCompatible(settings, {
      fetch: fakeFetch(new Response('no', { status: 401 })).fetch,
      logger,
    })
    await expect(refused.generate(request)).rejects.toMatchObject({ kind: 'refused' })

    const down = openAiCompatible(settings, {
      fetch: () => Promise.reject(new TypeError('fetch failed')),
      logger,
    })
    await expect(down.generate(request)).rejects.toBeInstanceOf(LlmError)
    await expect(down.generate(request)).rejects.toMatchObject({ kind: 'unreachable' })
  })
})

describe('parseReply', () => {
  it('reads bare JSON and fenced JSON alike', () => {
    expect(parseReply('{"a":1}')).toEqual({ a: 1 })
    expect(parseReply('```\n{"a":1}\n```')).toEqual({ a: 1 })
  })
})

describe('Remembered', () => {
  it('makes an answer once per input while it is fresh', async () => {
    const remembered = new Remembered(1000)
    let made = 0
    const make = async () => ++made
    expect(await remembered.get('k', make, 0)).toBe(1)
    expect(await remembered.get('k', make, 500)).toBe(1)
    expect(await remembered.get('k', make, 1500)).toBe(2)
    expect(Remembered.key('a', 1)).not.toBe(Remembered.key('a', 2))
  })
})

describe('tools', () => {
  const calls = (...list: { name: string; args: string }[]): Response =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: null,
              tool_calls: list.map((each, index) => ({
                id: `call_${index}`,
                type: 'function',
                function: { name: each.name, arguments: each.args },
              })),
            },
          },
        ],
      }),
    )
  const ran: string[] = []
  const search = tool({
    name: 'search_songs',
    description: 'Find songs',
    parameters: z.object({ text: z.string() }),
    run: ({ text }) => {
      ran.push(text)
      return [{ id: 1, title: `${text} song` }]
    },
  })

  it('runs the model’s calls here, sends the results back, then takes its answer', async () => {
    ran.length = 0
    const { fetch, calls: sent } = fakeFetch(
      calls({ name: 'search_songs', args: '{"text":"rain"}' }, { name: 'nope', args: '{}' }),
      calls({ name: 'search_songs', args: '{"text": 3}' }),
      reply('{"n": 1, "why": "found it"}'),
    )
    const llm = openAiCompatible(settings, { fetch, logger })
    const { value } = await llm.generate({ ...request, tools: [search], webSearch: true })

    expect(value).toEqual({ n: 1, why: 'found it' })
    expect(ran).toEqual(['rain'])
    const first = sent[0]!.body
    expect(first['tools']).toEqual([
      {
        type: 'function',
        function: {
          name: 'search_songs',
          description: 'Find songs',
          parameters: jsonSchemaOf(z.object({ text: z.string() })),
        },
      },
    ])
    expect(first['tool_choice']).toBe('auto')
    expect(first['web_search_options']).toEqual({})
    // The results go back as tool messages, a wrong name or wrong arguments as an error.
    const messages = sent[2]!.body['messages'] as { role: string; content: string }[]
    expect(messages.filter(m => m.role === 'tool').map(m => m.content)).toEqual([
      '[{"id":1,"title":"rain song"}]',
      '{"error":"There is no tool called nope."}',
      expect.stringContaining('Wrong arguments'),
    ])
  })

  it('stops offering calls after its rounds, so the model has to answer', async () => {
    const { fetch, calls: sent } = fakeFetch(
      calls({ name: 'search_songs', args: '{"text":"a"}' }),
      reply('{"n": 2, "why": "enough"}'),
    )
    const llm = openAiCompatible(settings, { fetch, logger })
    const { value } = await llm.generate({ ...request, tools: [search], maxRounds: 1 })
    expect(value).toEqual({ n: 2, why: 'enough' })
    expect(sent.map(each => each.body['tool_choice'])).toEqual(['auto', 'none'])
    expect(sent[0]!.body['web_search_options']).toBeUndefined()
  })

  it('runs one reply’s calls in the order written, a later one seeing what an earlier one made', async () => {
    const made = new Map<string, string>()
    const keep = tool({
      name: 'keep',
      description: 'Keep a word',
      parameters: z.object({ as: z.string(), word: z.string() }),
      run: ({ as, word }) => void made.set(as, word),
    })
    const read = tool({
      name: 'read',
      description: 'Read a kept word',
      parameters: z.object({ from: z.string() }),
      run: ({ from }) => {
        const word = made.get(from)
        if (word === undefined) throw new Error(`nothing kept as ${from}`)
        return word
      },
    })
    const { fetch, calls: sent } = fakeFetch(
      calls(
        { name: 'read', args: '{"from":"a"}' },
        { name: 'keep', args: '{"as":"a","word":"rain"}' },
        { name: 'read', args: '{"from":"a"}' },
      ),
      reply('{"n": 1, "why": "rain"}'),
    )
    const llm = openAiCompatible(settings, { fetch, logger })
    await llm.generate({ ...request, tools: [keep, read] })
    const messages = sent[1]!.body['messages'] as { role: string; content: string }[]
    // The first read came before the keep, so it failed, and said so to the model.
    expect(messages.filter(m => m.role === 'tool').map(m => m.content)).toEqual([
      '{"error":"nothing kept as a"}',
      'null',
      '"rain"',
    ])
  })

  it('offers no more calls once its time is spent', async () => {
    const { fetch, calls: sent } = fakeFetch(reply('{"n": 1, "why": "late"}'))
    const llm = openAiCompatible(settings, { fetch, logger })
    await llm.generate({ ...request, tools: [search], budgetMs: 0 })
    expect(sent[0]!.body['tool_choice']).toBe('none')
  })
})

describe('a watched call', () => {
  /** A streamed reply as cli-bridge sends it: one `data:` event per chunk, then [DONE]. */
  const stream = (...chunks: unknown[]): Response =>
    new Response(
      [...chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`), 'data: [DONE]\n\n'].join(''),
      { headers: { 'content-type': 'text/event-stream' } },
    )
  const delta = (d: Record<string, unknown>, finish: string | null = null, extra = {}) => ({
    choices: [{ index: 0, delta: d, finish_reason: finish }],
    ...extra,
  })
  const look = tool({
    name: 'look',
    description: 'Look something up',
    parameters: z.object({ what: z.string() }),
    run: ({ what }) => ({ found: what }),
    says: ({ what }) => `Look up “${what}”`,
  })

  it('streams, telling its thinking, its planned calls in their tools’ words, each as it runs, and its web reads', async () => {
    const told: string[] = []
    const { fetch, calls: sent } = fakeFetch(
      stream(
        delta({ role: 'assistant', content: '' }),
        delta({ reasoning_content: 'They want two things.' }),
        delta({ reasoning_content: '\n\nLooking both ' }),
        delta({ reasoning_content: 'up.' }),
        delta({
          web_tool: { id: 'w1', name: 'web_search', input: { query: 'aimer' }, status: 'running' },
        }),
        delta({ web_tool: { id: 'w1', name: 'web_search', status: 'done' } }),
        delta({
          tool_calls: [
            { index: 0, id: 'c1', type: 'function', function: { name: 'look', arguments: '{"wh' } },
          ],
        }),
        delta({ tool_calls: [{ index: 0, function: { arguments: 'at":"rain"}' } }] }),
        delta({
          tool_calls: [
            { index: 1, id: 'c2', type: 'function', function: { name: 'look', arguments: '{}' } },
          ],
        }),
        delta({}, 'tool_calls', { paused_run: 'run-1' }),
        { choices: [], usage: { prompt_tokens: 9, completion_tokens: 3 } },
      ),
      stream(
        delta({ content: '{"n": 2, ' }),
        delta({ content: '"why": "rain"}' }),
        delta({}, 'stop'),
      ),
    )
    const llm = openAiCompatible(settings, { fetch, logger })
    const { value } = await llm.generate({
      ...request,
      tools: [look],
      watch: {
        planned: calls => told.push(`planned ${calls.map(call => call.text).join(' / ')}`),
        running: id => told.push(`running ${id}`),
        ran: (id, failed) => told.push(`ran ${id}${failed ? ' (failed)' : ''}`),
        again: () => told.push('again'),
        thought: text => told.push(`thought ${text}`),
        web: event => told.push(`web ${event.kind} ${event.what} ${event.state}`),
      },
    })

    expect(value).toEqual({ n: 2, why: 'rain' })
    expect(sent[0]!.body).toMatchObject({ stream: true, stream_options: { include_usage: true } })
    expect(told).toEqual([
      'thought They want two things.',
      'thought Looking both',
      'thought Looking both up.',
      'web search aimer running',
      'web search  done',
      // Arguments that do not fit are named by their tool.
      'planned Look up “rain” / look',
      'running c1',
      'ran c1',
      'running c2',
      'ran c2 (failed)',
      'again',
    ])
    // The calls went back as one reply, and the waiting run is continued, not let go.
    const messages = sent[1]!.body['messages'] as { role: string; tool_calls?: unknown[] }[]
    expect(messages.find(m => m.role === 'assistant')?.tool_calls).toEqual([
      { id: 'c1', type: 'function', function: { name: 'look', arguments: '{"what":"rain"}' } },
      { id: 'c2', type: 'function', function: { name: 'look', arguments: '{}' } },
    ])
  })

  it('fails on a chunk that says it stopped partway', async () => {
    const { fetch } = fakeFetch(
      stream(delta({ content: '{"n"' }), { error: { message: 'usage limit' } }),
    )
    const llm = openAiCompatible(settings, { fetch, logger })
    await expect(llm.generate({ ...request, watch: {} })).rejects.toMatchObject({
      kind: 'unreachable',
      message: expect.stringContaining('usage limit'),
    })
  })

  it('reads a reply in one piece from an endpoint that does not stream', async () => {
    const { fetch } = fakeFetch(reply('{"n": 1, "why": "whole"}'))
    const llm = openAiCompatible(settings, { fetch, logger })
    const { value } = await llm.generate({ ...request, watch: {} })
    expect(value).toEqual({ n: 1, why: 'whole' })
  })
})

describe('a run the endpoint keeps waiting', () => {
  /** A reply with tool calls that left cli-bridge's process waiting, as `paused_run` says. */
  const paused = (run: string, ...list: { name: string; args: string }[]): Response =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: null,
              tool_calls: list.map((each, index) => ({
                id: `toolu_${index}`,
                type: 'function',
                function: { name: each.name, arguments: each.args },
              })),
            },
            finish_reason: 'tool_calls',
          },
        ],
        paused_run: run,
      }),
    )
  const look = tool({ name: 'look', description: 'Look', parameters: z.object({}), run: () => 1 })
  const answer = tool({
    name: 'answer',
    description: 'Answer',
    parameters: Answer,
    ends: true,
    run: args => args,
  })

  it('is let go once a call ends the task, as its results never go back', async () => {
    const { fetch, released } = fakeFetch(
      paused('r1', { name: 'answer', args: '{"n": 1, "why": "done"}' }),
    )
    await openAiCompatible(settings, { fetch, logger }).generate({ ...request, tools: [answer] })
    expect(released).toEqual([
      {
        url: 'http://127.0.0.1:8787/v1/paused_runs/r1',
        after: 1,
        headers: { Authorization: 'Bearer k' },
      },
    ])
  })

  it('is not let go when the results go back and continue it', async () => {
    const { fetch, released } = fakeFetch(
      paused('r1', { name: 'look', args: '{}' }),
      paused('r1', { name: 'answer', args: '{"n": 2, "why": "looked"}' }),
    )
    await openAiCompatible(settings, { fetch, logger }).generate({
      ...request,
      tools: [look, answer],
    })
    // Only after the answering call, the second request's.
    expect(released.map(each => each.after)).toEqual([2])
  })

  it('is let go before the answer is asked for without tools', async () => {
    const { fetch, released } = fakeFetch(
      paused('r1', { name: 'look', args: '{}' }),
      reply('{"n": 3, "why": "with what it has"}'),
    )
    await openAiCompatible(settings, { fetch, logger }).generate({
      ...request,
      tools: [look, answer],
      maxRounds: 1,
    })
    expect(released.map(each => [each.url.split('/').at(-1), each.after])).toEqual([['r1', 1]])
  })

  it('is let go when nobody waits any more', async () => {
    const waiting = new AbortController()
    const stopping = tool({
      name: 'look',
      description: 'Look',
      parameters: z.object({}),
      run: () => {
        waiting.abort()
        throw new LlmError('stopped', 'gone')
      },
    })
    const { fetch, released } = fakeFetch(paused('r1', { name: 'look', args: '{}' }))
    await expect(
      openAiCompatible(settings, { fetch, logger }).generate({
        ...request,
        tools: [stopping],
        signal: waiting.signal,
      }),
    ).rejects.toMatchObject({ kind: 'stopped' })
    expect(released).toHaveLength(1)
  })

  it('is never asked of an endpoint that names no waiting run', async () => {
    const { fetch, released } = fakeFetch(
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: null,
                tool_calls: [
                  {
                    id: 'a',
                    type: 'function',
                    function: { name: 'answer', arguments: '{"n": 1, "why": "x"}' },
                  },
                ],
              },
            },
          ],
        }),
      ),
    )
    await openAiCompatible(settings, { fetch, logger }).generate({ ...request, tools: [answer] })
    expect(released).toEqual([])
  })
})

describe('how a call is asked for', () => {
  /** A logger that keeps what it is told. */
  function keeping() {
    const lines: { message: string; fields: unknown }[] = []
    const log = (message: string, fields?: unknown) => void lines.push({ message, fields })
    const logger: Logger = {
      debug: log,
      info: log,
      warn: log,
      error: log,
      child: () => logger,
    }
    return { logger, lines }
  }

  it('asks for JSON as text with the schema in the prompt, and still checks and repairs it', async () => {
    const { fetch, calls } = fakeFetch(reply('{"n": "two"}'), reply('{"n": 2, "why": "calm"}'))
    const llm = openAiCompatible(settings, { fetch, logger })
    const { value } = await llm.generate({ ...request, json: 'text' })
    expect(value).toEqual({ n: 2, why: 'calm' })
    const body = calls[0]!.body
    expect(body['response_format']).toEqual({ type: 'json_object' })
    const system = (body['messages'] as { content: string }[])[0]!.content
    expect(system).toBe(asksForText('sys', 'test-task', jsonSchemaOf(Answer)))
    expect(system).toContain(JSON.stringify(jsonSchemaOf(Answer)))
    const repair = (calls[1]!.body['messages'] as { role: string; content: string }[]).at(-1)!
    expect(repair.content).toContain('does not match the required JSON schema')
  })

  it('asks the fast tier to think little, unless the task says', async () => {
    const { fetch, calls } = fakeFetch(
      reply('{"n": 1, "why": "a"}'),
      reply('{"n": 1, "why": "a"}'),
      reply('{"n": 1, "why": "a"}'),
    )
    const llm = openAiCompatible(settings, { fetch, logger })
    await llm.generate(request)
    await llm.generate({ ...request, tier: 'smart' })
    await llm.generate({ ...request, tier: 'smart', effort: 'high' })
    expect(calls.map(each => each.body['reasoning_effort'])).toEqual(['low', undefined, 'high'])
  })

  it('logs every request’s tokens, a repair’s too', async () => {
    const used = (content: string, out: number) =>
      new Response(
        JSON.stringify({
          choices: [{ message: { content } }],
          usage: {
            prompt_tokens: 100,
            completion_tokens: out,
            prompt_tokens_details: { cached_tokens: 80 },
          },
        }),
      )
    const { fetch } = fakeFetch(used('nope', 7), used('{"n": 1, "why": "a"}', 9))
    const { logger: kept, lines } = keeping()
    await openAiCompatible(settings, { fetch, logger: kept }).generate(request)
    expect(lines.find(line => line.message === 'model call')?.fields).toMatchObject({
      attempts: 2,
      requests: 2,
      tokensIn: 200,
      tokensOut: 16,
      tokensCached: 160,
    })
  })

  it('fails at once on a reply cut off at its length limit, with no repair turn', async () => {
    const { fetch, calls } = fakeFetch(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"n": 1, "wh' }, finish_reason: 'length' }],
        }),
      ),
    )
    await expect(
      openAiCompatible(settings, { fetch, logger }).generate(request),
    ).rejects.toMatchObject({ kind: 'invalid', message: expect.stringContaining('length limit') })
    expect(calls).toHaveLength(1)
  })

  it('logs the settings the endpoint says it ignored', async () => {
    const { fetch } = fakeFetch(
      new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"n": 1, "why": "a"}' } }],
          warnings: ['seed=7 was ignored: the CLI has no setting for it'],
        }),
      ),
    )
    const { logger: kept, lines } = keeping()
    await openAiCompatible(settings, { fetch, logger: kept }).generate(request)
    expect(lines.find(line => line.message === 'model endpoint ignored a setting')?.fields).toEqual(
      {
        task: 'test-task',
        warnings: ['seed=7 was ignored: the CLI has no setting for it'],
      },
    )
  })

  it('waits no longer than the task says, nor than the settings', async () => {
    const waited: number[] = []
    const fetch = async (_url: string, init?: RequestInit): Promise<Response> => {
      const signal = init!.signal!
      const started = Date.now()
      await new Promise(resolve => signal.addEventListener('abort', resolve))
      waited.push(Date.now() - started)
      throw new Error('timed out')
    }
    const llm = openAiCompatible({ ...settings, timeoutMs: 60 }, { fetch, logger })
    await expect(llm.generate({ ...request, timeoutMs: 20 })).rejects.toMatchObject({
      kind: 'unreachable',
    })
    await expect(llm.generate({ ...request, timeoutMs: 5000 })).rejects.toMatchObject({
      kind: 'unreachable',
    })
    expect(waited[0]).toBeLessThan(55)
    expect(waited[1]).toBeLessThan(1000)
  })
})

describe('Gate', () => {
  it('lets at most its size through at once, the rest in the order they came', async () => {
    const gate = new Gate(2)
    let inFlight = 0
    let most = 0
    const order: number[] = []
    const work = (n: number) => async () => {
      inFlight++
      most = Math.max(most, inFlight)
      await new Promise(resolve => setTimeout(resolve, 5))
      order.push(n)
      inFlight--
      return n
    }
    const done = await Promise.all([1, 2, 3, 4, 5].map(n => gate.run(work(n))))
    expect(done).toEqual([1, 2, 3, 4, 5])
    expect(most).toBe(2)
    expect(order).toEqual([1, 2, 3, 4, 5])
    expect(gate.queued).toBe(0)
  })

  it('lets a wait be given up, and the turn goes to the next', async () => {
    const gate = new Gate(1)
    let release = () => {}
    const first = gate.run(() => new Promise<void>(resolve => (release = resolve)))
    const stop = new AbortController()
    const given = gate.run(async () => 'never', stop.signal)
    const third = gate.run(async () => 'third')
    expect(gate.queued).toBe(2)
    stop.abort()
    await expect(given).rejects.toThrow('stopped while waiting')
    expect(gate.queued).toBe(1)
    release()
    await first
    expect(await third).toBe('third')
  })

  it('queues an endpoint’s requests here, past its limit', async () => {
    const one = endpointLlm({ t: [{ n: 1 }, { n: 2 }, { n: 3 }] }, { concurrency: 1, delayMs: 5 })
    const two = endpointLlm({ t: [{ n: 1 }, { n: 2 }, { n: 3 }] }, { concurrency: 2, delayMs: 5 })
    const asked = { ...request, task: 't', schema: z.object({ n: z.number() }) }
    await Promise.all([1, 2, 3].map(() => one.generate(asked)))
    await Promise.all([1, 2, 3].map(() => two.generate(asked)))
    expect(one.most()).toBe(1)
    expect(two.most()).toBe(2)
  })
})
