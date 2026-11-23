import type { AI_ERROR } from '@selfmp3/shared'
import { z } from 'zod/v4'
import { messageOf } from '@selfmp3/shared'
import type { Logger } from '../logger.js'
import { sha256 } from '../util/hash.js'

/**
 * The one door to a language model (docs/features/ai.md).
 *
 * Any endpoint that speaks OpenAI's chat completions with
 * `response_format: json_schema` will do: cli-bridge running beside the
 * server, Anthropic's or OpenAI's own, Ollama. One `fetch`, no SDK, so changing
 * provider is a base URL and two model names.
 *
 * A task never names a model. It asks for a tier, `fast` for planning and small
 * jobs and `smart` for judging, and the settings say what each tier is.
 *
 * Every reply is parsed and checked against the task's schema here, whatever
 * the endpoint promised: asking for JSON is not receiving it. A reply that
 * fails gets one repair turn with the validation error, then the call fails.
 * So a task may ask for its JSON as text (`json: 'text'`): the schema goes in
 * the system prompt and `response_format` is plain `json_object`. Through
 * cli-bridge that is the faster way: a `json_schema` there becomes a tool the
 * model fills in, at about twice the output tokens, and re-asked out of our
 * sight when it does not fit (~/ask-eval-selfmp3/PERF.md, 2026-10-27). A
 * task says how hard the model should think (`effort`, sent as
 * `reasoning_effort`); the fast tier thinks little unless it says otherwise.
 * Each call's tokens are logged, so a retry nobody asked for shows.
 *
 * A task may offer tools (`LlmTool`): the model calls them, they run here and
 * their results go back, a few rounds at most, and then it answers in the
 * schema. That is OpenAI's own `tools` with `response_format`, so any
 * endpoint that takes both will do. The calls of one reply run one after
 * another in the order the model wrote them, so a later one can use what an
 * earlier one made (a set of songs it named, `workingSet.ts`): a plan of
 * several steps costs one round. A call that fails, its arguments wrong or
 * its tool throwing, goes back as that call's result for the model to read,
 * never as the task's failure. A task's tools stop being offered after its
 * rounds or its time (`maxRounds`, `budgetMs`), so it answers with what it has.
 * When one of them answers (`ends`, Ask's `respond`), calling it is the one
 * way to answer while tools are offered, as OpenAI's agents stop at a named
 * tool: the schema is not in the prompt and no `response_format` is sent, and
 * words instead of a call are sent back once. Only once the tools are gone is
 * the answer asked for as JSON, with the schema. Nothing forces the call
 * (`tool_choice: required`): the Claude API refuses that on its newest models.
 * `webSearch` asks the endpoint to let the model search the web itself
 * (`web_search_options`); one that cannot ignores it.
 *
 * cli-bridge gives the model these tools as real tools and keeps its process
 * waiting for their results (`paused_run` in the reply); the next request,
 * carrying them, continues it. When the results will not go back (a call
 * ended the task, the tools were taken away, nobody waits), that process is
 * let go at once rather than left holding memory until it times out.
 *
 * At most a few requests are in flight to one endpoint at a time
 * (`SELFMP3_AI_CONCURRENCY`, 2 to match cli-bridge's own limit), the rest
 * queued here in the order they were made: a tool that asks a model of its
 * own, or a pipeline that asks several at once, waits in this process rather
 * than in the endpoint, where a queued request's time would count against
 * its timeout.
 *
 * A task someone is watching (`watch`) streams its replies: the model's
 * thinking as it writes it (cli-bridge's summaries, a sentence on what it
 * found and will do next), each round's calls worded by their tools before
 * any runs, each call as it runs, and the web searches and pages the model
 * reads itself (cli-bridge's `web_tool` deltas). That is what Ask's list of
 * steps is made of (`progress.ts`).
 *
 * Schemas are zod v4 (`zod/v4`, shipped inside the zod already installed),
 * because v4 turns a schema into the JSON Schema the request carries; the rest
 * of the server stays on v3. Only this folder sees them.
 */

type Tier = 'fast' | 'smart'
type Effort = 'low' | 'medium' | 'high'

interface LlmSettings {
  /** Up to and including `/v1`. */
  readonly baseUrl: string
  readonly apiKey: string | null
  readonly models: Readonly<Record<Tier, string>>
  readonly timeoutMs: number
  /** Requests in flight to this endpoint at once, from every library on the server. */
  readonly concurrency?: number
}

export interface GenerateRequest<T> {
  /** Names the call in logs and in the request's schema name. */
  readonly task: string
  readonly tier: Tier
  /** The same text on every call of a task, so a provider can cache it. */
  readonly system: string
  readonly prompt: string
  readonly schema: z.ZodType<T>
  /**
   * Each request's longest wait, shorter than the settings' for a call that
   * should be quick (a route, a plan) or that someone is watching.
   */
  readonly timeoutMs?: number
  /** How the JSON is asked for: in `response_format` (the default), or as text, the schema in the prompt. */
  readonly json?: 'schema' | 'text'
  /** How hard the model thinks: `low` unless said for the fast tier, the endpoint's own for smart. */
  readonly effort?: Effort
  /** What the model may look up before it answers, run here (`tool`). */
  readonly tools?: readonly LlmTool[]
  /** Rounds of tool calls before it must answer. */
  readonly maxRounds?: number
  /** Time, from the first request, after which no more tool calls are offered. */
  readonly budgetMs?: number
  /** Let the model search and read the web itself for this call. */
  readonly webSearch?: boolean
  /** Aborted once nobody waits for the answer: the call in flight is dropped, and no more are made. */
  readonly signal?: AbortSignal
  /**
   * What is wrong with an answer that fits the schema, said back once for the
   * model to mend, as a reply that does not fit is; null when it stands. Not
   * asked of an answer an ending tool gave, whose own run checked it, nor of
   * the mended one, which is taken as it is.
   */
  readonly check?: (value: T) => Promise<string | null>
  /** Told how the call is going, for someone waiting on it: its replies then stream. */
  readonly watch?: Watch
}

/** A web search or page the model reads itself, as the endpoint reports it (cli-bridge). */
export interface WebEvent {
  readonly id: string
  readonly kind: 'search' | 'page'
  /** The search's words or the page's address; empty once it is over. */
  readonly what: string
  readonly state: 'running' | 'done' | 'failed'
}

/** A planned call, in the words its tool gives it (`says`). */
export interface PlannedCall {
  readonly id: string
  readonly text: string
}

/** What a watched call tells as it goes (`GenerateRequest.watch`). */
export interface Watch {
  /** A round's calls, before any of them runs. */
  readonly planned?: (calls: readonly PlannedCall[]) => void
  readonly running?: (id: string) => void
  /** Ran; `failed` when its arguments were wrong or it threw, which goes back to the model. */
  readonly ran?: (id: string, failed: boolean) => void
  /** The model is asked again, having seen what its calls came back with. */
  readonly again?: () => void
  /** The model's latest thought, as it writes it. */
  readonly thought?: (text: string) => void
  readonly web?: (event: WebEvent) => void
}

/** Something the model may call: its arguments are checked against `parameters` before `run`. */
export interface LlmTool {
  readonly name: string
  readonly description: string
  readonly parameters: z.ZodType
  readonly run: (args: never) => unknown
  /**
   * The call that answers (a terminal tool, Ask's `respond`): when it runs
   * without throwing, the task is done and its arguments are the answer, read
   * with the task's schema; the calls after it in that reply are not run. When
   * it throws, the error goes back like any tool's, for the model to mend.
   */
  readonly ends?: boolean
  /** A call to it in a few plain words, for someone watching ("Look up “Aimer” on 网易云"). */
  readonly says?: (args: never) => string
}

/** A tool, with its arguments' type read off its schema. */
export function tool<A>(entry: {
  name: string
  description: string
  parameters: z.ZodType<A>
  run: (args: A) => unknown
  ends?: boolean
  says?: (args: A) => string
}): LlmTool {
  return entry
}

const DEFAULT_ROUNDS = 6
/**
 * How long a call that should be quick may take: one that writes a short form
 * (a route, a plan) takes 2–9 s, so past this it has failed, not slowed down.
 */
export const QUICK_MS = 30_000
/** How long a pick from a table may take: 5–12 s measured. */
export const PICK_MS = 60_000
/** Requests in flight to one endpoint at once, when the settings do not say. */
const DEFAULT_CONCURRENCY = 2
/** The most of one tool result sent back, so one big answer cannot fill the context. */
const RESULT_CHARS = 24_000

interface Generated<T> {
  readonly value: T
  readonly ms: number
}

export interface Llm {
  readonly generate: <T>(request: GenerateRequest<T>) => Promise<Generated<T>>
}

/**
 * Why a call did not produce an answer, in the words a screen needs.
 *
 * `off`: nothing is set up. `unreachable`: the endpoint did not answer.
 * `busy`: it answered with a rate or usage limit. `refused`: the key was not
 * accepted. `invalid`: it answered, twice, with something the schema rejects.
 * `stopped`: whoever asked stopped waiting. Each is sent with its own code,
 * from packages/shared's `AI_ERROR`, which is what a client tells them apart by.
 */
type LlmFailure = keyof typeof AI_ERROR

export class LlmError extends Error {
  readonly kind: LlmFailure
  constructor(kind: LlmFailure, message: string) {
    super(message)
    this.name = 'LlmError'
    this.kind = kind
  }
}

/** Why a model did not answer, the way a screen can show it. */
export const llmFailureWords: Readonly<Record<LlmFailure, string>> = {
  off: 'Smart features aren’t set up on your server.',
  busy: 'The model is over its limit for now. Try again later.',
  unreachable: 'Your server couldn’t reach the model.',
  refused: 'The model’s endpoint refused your server’s key.',
  invalid: 'The model’s answer didn’t make sense. Try again.',
  stopped: 'Stopped.',
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

const ToolCallSchema = z.object({
  id: z.string(),
  type: z.literal('function').optional(),
  function: z.object({ name: z.string(), arguments: z.string() }),
})
type ToolCall = z.infer<typeof ToolCallSchema>

type ChatMessage =
  | { readonly role: 'system' | 'user'; readonly content: string }
  | {
      readonly role: 'assistant'
      readonly content: string | null
      readonly tool_calls?: ToolCall[]
    }
  | { readonly role: 'tool'; readonly tool_call_id: string; readonly content: string }

/** What a reply says it cost, where the endpoint says (cli-bridge does). */
const UsageSchema = z
  .object({
    prompt_tokens: z.number().optional(),
    completion_tokens: z.number().optional(),
    prompt_tokens_details: z.object({ cached_tokens: z.number().optional() }).nullish(),
  })
  .nullish()

const ChatReplySchema = z.object({
  usage: UsageSchema,
  choices: z
    .array(
      z.object({
        message: z.object({
          content: z.string().nullable(),
          tool_calls: z.array(ToolCallSchema).nullable().optional(),
        }),
        finish_reason: z.string().nullish(),
      }),
    )
    .min(1),
  /** cli-bridge's: the process left waiting for this reply's tool results. */
  paused_run: z.string().optional(),
  /** cli-bridge's: settings it could not apply. */
  warnings: z.array(z.string()).optional(),
})

/** One chunk of a streamed reply, as much of it as is read here. */
const StreamChunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            reasoning_content: z.string().nullish(),
            tool_calls: z
              .array(
                z.object({
                  index: z.number(),
                  id: z.string().nullish(),
                  function: z
                    .object({ name: z.string().nullish(), arguments: z.string().nullish() })
                    .nullish(),
                }),
              )
              .nullish(),
            /** cli-bridge's: a web search or page Claude Code reads itself. */
            web_tool: z.unknown().optional(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  usage: UsageSchema,
  paused_run: z.string().optional(),
  /** A failure after the reply had begun, said in a chunk of its own. */
  error: z.object({ message: z.string().optional() }).nullish(),
})

const WebToolSchema = z.object({
  id: z.string(),
  name: z.enum(['web_search', 'web_fetch']),
  input: z.object({ query: z.string().optional(), url: z.string().optional() }).nullish(),
  status: z.enum(['running', 'done', 'failed']),
})

/** The paragraph of thinking being written now: what it found and will do next. */
function lastThought(reasoning: string): string {
  return (
    reasoning
      .trim()
      .split(/\n\s*\n/)
      .at(-1)
      ?.trim() ?? ''
  )
}

/**
 * A streamed reply read to its end and put back together as the one-piece
 * reply it stands for, telling `watch` its thinking and web reads on the way.
 */
async function streamed(response: Response, watch: Watch, task: string): Promise<unknown> {
  const reader: ReadableStreamDefaultReader<Uint8Array> | undefined = response.body?.getReader()
  if (!reader) throw new LlmError('invalid', `The model's reply to ${task} was empty`)
  const decoder = new TextDecoder()
  let buffer = ''
  let content = ''
  let reasoning = ''
  const calls: { id: string; name: string; arguments: string }[] = []
  let finish: string | null = null
  let usage: unknown = null
  let paused: string | undefined
  const take = (data: string): void => {
    if (data === '[DONE]' || data === '') return
    let raw: unknown
    try {
      raw = JSON.parse(data)
    } catch {
      return
    }
    const chunk = StreamChunkSchema.safeParse(raw)
    if (!chunk.success) return
    if (chunk.data.error) {
      throw new LlmError(
        'unreachable',
        `The model stopped partway: ${chunk.data.error.message ?? 'no reason given'}`,
      )
    }
    if (chunk.data.usage) usage = chunk.data.usage
    if (chunk.data.paused_run) paused = chunk.data.paused_run
    for (const choice of chunk.data.choices ?? []) {
      if (choice.finish_reason) finish = choice.finish_reason
      const delta = choice.delta
      if (!delta) continue
      if (delta.content) content += delta.content
      if (delta.reasoning_content) {
        reasoning += delta.reasoning_content
        const thought = lastThought(reasoning)
        if (thought) watch.thought?.(thought)
      }
      for (const part of delta.tool_calls ?? []) {
        const call = (calls[part.index] ??= { id: '', name: '', arguments: '' })
        if (part.id) call.id = part.id
        if (part.function?.name) call.name += part.function.name
        if (part.function?.arguments) call.arguments += part.function.arguments
      }
      const web = WebToolSchema.safeParse(delta.web_tool)
      if (web.success) {
        watch.web?.({
          id: web.data.id,
          kind: web.data.name === 'web_search' ? 'search' : 'page',
          what: web.data.input?.query ?? web.data.input?.url ?? '',
          state: web.data.status,
        })
      }
    }
  }
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true }).replace(/\r/g, '')
    for (let at = buffer.indexOf('\n\n'); at >= 0; at = buffer.indexOf('\n\n')) {
      const event = buffer.slice(0, at)
      buffer = buffer.slice(at + 2)
      for (const line of event.split('\n')) {
        if (line.startsWith('data:')) take(line.slice(5).trim())
      }
    }
  }
  const listed = calls.filter(Boolean)
  return {
    usage,
    ...(paused ? { paused_run: paused } : {}),
    choices: [
      {
        message: {
          content: content || null,
          ...(listed.length > 0
            ? {
                tool_calls: listed.map(call => ({
                  id: call.id,
                  type: 'function' as const,
                  function: { name: call.name, arguments: call.arguments },
                })),
              }
            : {}),
        },
        finish_reason: finish,
      },
    ],
  }
}

/**
 * One call run: its arguments checked, its answer as JSON, a failure said as
 * an error for the model to read. Only a stop is thrown: nobody is waiting.
 */
async function runCall(
  tools: readonly LlmTool[],
  call: ToolCall,
  stop: AbortSignal | undefined,
): Promise<{ content: string; failed: boolean; ended?: unknown }> {
  const failed = (error: string) => ({ content: JSON.stringify({ error }), failed: true })
  const found = tools.find(each => each.name === call.function.name)
  if (!found) return failed(`There is no tool called ${call.function.name}.`)
  let args: unknown
  try {
    args = JSON.parse(call.function.arguments || '{}')
  } catch {
    return failed('The arguments were not JSON.')
  }
  const parsed = found.parameters.safeParse(args)
  if (!parsed.success) return failed(`Wrong arguments: ${issuesOf(parsed.error)}`)
  try {
    const ran = await found.run(parsed.data as never)
    if (found.ends) return { content: '{"ok":true}', failed: false, ended: args }
    const result = JSON.stringify(ran) ?? 'null'
    return {
      content:
        result.length > RESULT_CHARS
          ? `${result.slice(0, RESULT_CHARS)}… (cut short: ask for less)`
          : result,
      failed: false,
    }
  } catch (caught) {
    if (stop?.aborted || (caught instanceof LlmError && caught.kind === 'stopped')) throw caught
    return failed(messageOf(caught))
  }
}

/** A call in its tool's words, or its tool's name when it has none or its arguments are wrong. */
function wordingOf(tools: readonly LlmTool[], call: ToolCall): string {
  const found = tools.find(each => each.name === call.function.name)
  if (!found?.says) return call.function.name
  try {
    const parsed = found.parameters.safeParse(JSON.parse(call.function.arguments || '{}'))
    return parsed.success ? found.says(parsed.data as never) : call.function.name
  } catch {
    return call.function.name
  }
}

/**
 * At most `size` pieces of work at once; the rest wait their turn, first come
 * first served. A wait given up (`stop`) leaves the queue.
 */
export class Gate {
  #free: number
  readonly #waiting: (() => void)[] = []
  constructor(readonly size: number) {
    this.#free = size
  }

  run<T>(work: () => Promise<T>, stop?: AbortSignal): Promise<T> {
    // With a turn free the work starts now, not a tick later, as a call with no gate would.
    if (this.#free > 0 && !stop?.aborted) {
      this.#free--
      return this.#during(work)
    }
    return this.#enter(stop).then(() => this.#during(work))
  }

  async #during<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } finally {
      this.#leave()
    }
  }

  /** How many are waiting for a turn. */
  get queued(): number {
    return this.#waiting.length
  }

  #enter(stop: AbortSignal | undefined): Promise<void> {
    if (stop?.aborted) return Promise.reject(new Error('stopped while waiting'))
    return new Promise((resolve, reject) => {
      const go = () => {
        stop?.removeEventListener('abort', leave)
        resolve()
      }
      const leave = () => {
        const at = this.#waiting.indexOf(go)
        if (at >= 0) this.#waiting.splice(at, 1)
        reject(new Error('stopped while waiting'))
      }
      this.#waiting.push(go)
      stop?.addEventListener('abort', leave, { once: true })
    })
  }

  #leave(): void {
    const next = this.#waiting.shift()
    if (next) next()
    else this.#free++
  }
}

/**
 * One gate per endpoint for the whole process: on a server working for
 * several libraries each has its own `Llm`, and the endpoint's limit is one.
 */
const gates = new Map<string, Gate>()

function gateFor(url: string, size: number): Gate {
  const key = `${url} ${size}`
  let gate = gates.get(key)
  if (!gate) {
    gate = new Gate(size)
    gates.set(key, gate)
  }
  return gate
}

/** What one request is: its messages and how the reply's JSON is asked for. */
interface Sending {
  readonly task: string
  readonly model: string
  readonly messages: readonly ChatMessage[]
  /**
   * What `response_format` asks for: this schema, any JSON object (the schema
   * is in the words), or nothing, while an ending tool is the way to answer.
   */
  readonly format: Record<string, unknown> | 'object' | 'none'
  readonly timeoutMs: number
  readonly offer: { tools: readonly LlmTool[]; callable: boolean; webSearch: boolean }
  readonly effort: Effort | undefined
  readonly stop: AbortSignal | undefined
  /** Someone watching: the reply streams, and what it says on the way is told. */
  readonly watch: Watch | undefined
}

/** A reply: its text, its tool calls, and the tokens it cost. */
interface Replied {
  readonly content: string
  readonly calls: ToolCall[]
  readonly tokens: { readonly in: number; readonly out: number; readonly cached: number }
  /** What the endpoint keeps waiting for this reply's tool results, where it says (cli-bridge). */
  readonly paused: string | null
}

/** A system prompt that asks for JSON as text, with the schema it must fit (`json: 'text'`). */
export function asksForText(system: string, task: string, schema: Record<string, unknown>): string {
  return `${system}\n\nReply with one JSON object and nothing else, no code fence, fitting this JSON Schema ("${task}"):\n${JSON.stringify(schema)}`
}

/**
 * What a task with an answering tool is told once its tools are gone: answer
 * with that tool's arguments, as JSON, in the schema when it goes as text.
 */
function closing(
  ender: LlmTool,
  task: string,
  schema: Record<string, unknown>,
  asText: boolean,
): string {
  const said = `No more tools: answer now with what you have. Reply with the arguments ${ender.name} takes, as one JSON object and nothing else, no code fence`
  return asText
    ? `${said}, fitting this JSON Schema ("${task}"):\n${JSON.stringify(schema)}`
    : `${said}.`
}

/** The JSON Schema a request carries: no `$schema` key, which some endpoints refuse. */
export function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(schema) as Record<string, unknown>
  return rest
}

/**
 * A reply's text as JSON. Models asked for JSON alone still sometimes wrap it
 * in a code fence, and that is not worth a repair turn.
 */
export function parseReply(text: string): unknown {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(text)
  return JSON.parse(fenced ? fenced[1]! : text)
}

function issuesOf(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map(issue => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('; ')
}

function stopped(task: string): LlmError {
  return new LlmError('stopped', `Nobody is waiting for ${task} any more`)
}

export function openAiCompatible(
  settings: LlmSettings,
  deps: { readonly fetch?: FetchLike; readonly logger: Logger },
): Llm {
  const fetchImpl = deps.fetch ?? fetch
  const logger = deps.logger.child('ai')
  const url = `${settings.baseUrl.replace(/\/+$/, '')}/chat/completions`
  const gate = gateFor(url, Math.max(1, settings.concurrency ?? DEFAULT_CONCURRENCY))

  async function ask(sending: Sending): Promise<Replied> {
    const { task, stop } = sending
    if (stop?.aborted) throw stopped(task)
    try {
      return await gate.run(() => send(sending), stop)
    } catch (caught) {
      if (stop?.aborted) throw stopped(task)
      throw caught
    }
  }

  /** One request, sent once the gate lets it through, and its reply read. */
  async function send({
    task,
    model,
    messages,
    format,
    timeoutMs,
    offer,
    effort,
    stop,
    watch,
  }: Sending): Promise<Replied> {
    let response: Response
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model,
          messages,
          ...(format === 'none'
            ? {}
            : {
                response_format:
                  format === 'object'
                    ? { type: 'json_object' }
                    : {
                        type: 'json_schema',
                        json_schema: {
                          name: task.replace(/[^a-zA-Z0-9_-]/g, '_'),
                          strict: true,
                          schema: format,
                        },
                      },
              }),
          ...(effort ? { reasoning_effort: effort } : {}),
          ...(offer.tools.length > 0
            ? {
                tools: offer.tools.map(each => ({
                  type: 'function',
                  function: {
                    name: each.name,
                    description: each.description,
                    parameters: jsonSchemaOf(each.parameters),
                  },
                })),
                tool_choice: offer.callable ? 'auto' : 'none',
              }
            : {}),
          ...(offer.webSearch ? { web_search_options: {} } : {}),
          ...(watch ? { stream: true, stream_options: { include_usage: true } } : {}),
        }),
        signal: stop
          ? AbortSignal.any([AbortSignal.timeout(timeoutMs), stop])
          : AbortSignal.timeout(timeoutMs),
      })
    } catch (caught) {
      if (stop?.aborted) throw stopped(task)
      throw new LlmError(
        'unreachable',
        `The model at ${settings.baseUrl} did not answer: ${messageOf(caught)}`,
      )
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).slice(0, 300)
      if (response.status === 429)
        throw new LlmError('busy', `The model is over a limit: ${detail}`)
      if (response.status === 401 || response.status === 403) {
        throw new LlmError('refused', `The model's endpoint refused the key: ${detail}`)
      }
      throw new LlmError('unreachable', `The model answered ${response.status}: ${detail}`)
    }
    // An endpoint that cannot stream answers in one piece, which is read as one.
    const streaming = watch && response.headers.get('content-type')?.includes('text/event-stream')
    const body: unknown = streaming
      ? await streamed(response, watch, task)
      : await response.json().catch(() => null)
    const warned = streaming ? response.headers.get('warning') : null
    if (warned) logger.warn('model endpoint ignored a setting', { task, warnings: [warned] })
    // Stopped while the reply was still arriving is a stop, not a reply that made no sense.
    if (stop?.aborted) throw stopped(task)
    const reply = ChatReplySchema.safeParse(body)
    if (!reply.success)
      throw new LlmError('invalid', 'The model sent something that is not a chat reply')
    if (reply.data.warnings?.length) {
      logger.warn('model endpoint ignored a setting', { task, warnings: reply.data.warnings })
    }
    const { message, finish_reason: finish } = reply.data.choices[0]!
    // Cut off at the endpoint's length limit: a repair turn would be cut off too.
    if (finish === 'length')
      throw new LlmError('invalid', `The model's answer to ${task} ran past its length limit`)
    const usage = reply.data.usage
    return {
      content: message.content ?? '',
      calls: message.tool_calls ?? [],
      tokens: {
        in: usage?.prompt_tokens ?? 0,
        out: usage?.completion_tokens ?? 0,
        cached: usage?.prompt_tokens_details?.cached_tokens ?? 0,
      },
      paused: reply.data.paused_run ?? null,
    }
  }

  /**
   * Lets go of what the endpoint keeps waiting for tool results this side
   * will never send: a call ended the task, the tools were taken away, or
   * nobody waits any more. Not gated, as it asks no model; a failure only
   * means it waits out its own time.
   */
  function release(paused: string): void {
    const at = `${settings.baseUrl.replace(/\/+$/, '')}/paused_runs/${encodeURIComponent(paused)}`
    fetchImpl(at, {
      method: 'DELETE',
      headers: settings.apiKey ? { Authorization: `Bearer ${settings.apiKey}` } : {},
      signal: AbortSignal.timeout(5_000),
    }).catch((caught: unknown) => {
      logger.debug('could not release a paused model run', { error: messageOf(caught) })
    })
  }

  return {
    async generate<T>(request: GenerateRequest<T>): Promise<Generated<T>> {
      const started = Date.now()
      const model = settings.models[request.tier]
      const schema = jsonSchemaOf(request.schema)
      const asText = request.json === 'text'
      const effort = request.effort ?? (request.tier === 'fast' ? 'low' : undefined)
      const tools = request.tools ?? []
      // With a tool that answers, calling it is the one way to answer while tools are offered.
      const ender = tools.find(each => each.ends)
      const messages: ChatMessage[] = [
        {
          role: 'system',
          content:
            asText && !ender ? asksForText(request.system, request.task, schema) : request.system,
        },
        { role: 'user', content: request.prompt },
      ]
      // Every request's tokens, the hidden ones included: what the call cost.
      const tokens = { in: 0, out: 0, cached: 0, requests: 0 }
      const maxRounds = request.maxRounds ?? DEFAULT_ROUNDS
      let rounds = 0
      let called = 0
      let failed = 0
      const toolNames: string[] = []
      // Told to answer by calling, once, after answering in words while it could call.
      let told = false
      // The tools taken away and the answer asked for as JSON: nothing more may be called.
      let closed = false
      // Within its rounds and its time, the model may call; after either, it answers.
      const mayCall = () =>
        !closed &&
        rounds < maxRounds &&
        (request.budgetMs === undefined || Date.now() - started < request.budgetMs)
      // The run cli-bridge keeps waiting for the last reply's tool results, until they go back.
      let open: string | null = null
      try {
        for (let attempt = 1; attempt <= 2; attempt++) {
          let text: string
          // Answered by an ending tool, which checked it as it ran.
          let byTool = false
          // The model's tool calls, run and answered, until it replies or runs out of rounds.
          for (;;) {
            const callable = mayCall()
            if (ender && !callable && !closed) {
              messages.push({ role: 'user', content: closing(ender, request.task, schema, asText) })
              closed = true
            }
            // No results go back while nothing may be called: let the waiting run go.
            if (open !== null && !callable) {
              release(open)
              open = null
            }
            // Its calls' results are back: the model looks again.
            if (messages.at(-1)?.role === 'tool') request.watch?.again?.()
            const reply = await ask({
              task: request.task,
              model,
              messages,
              format: ender && callable ? 'none' : asText ? 'object' : schema,
              timeoutMs: Math.min(request.timeoutMs ?? settings.timeoutMs, settings.timeoutMs),
              offer: { tools, callable, webSearch: request.webSearch === true },
              effort,
              stop: request.signal,
              watch: request.watch,
            })
            open = reply.paused
            tokens.in += reply.tokens.in
            tokens.out += reply.tokens.out
            tokens.cached += reply.tokens.cached
            tokens.requests++
            // Words where a call to the answering tool was wanted: told so once, then the tools go.
            if (ender && callable && reply.calls.length === 0) {
              rounds++
              messages.push(
                { role: 'assistant', content: reply.content },
                {
                  role: 'user',
                  content: told
                    ? closing(ender, request.task, schema, asText)
                    : `Answer by calling ${ender.name}: words written instead of a call never reach them.`,
                },
              )
              if (told) closed = true
              told = true
              continue
            }
            if (reply.calls.length === 0 || !callable) {
              text = reply.content
              break
            }
            rounds++
            called += reply.calls.length
            messages.push({
              role: 'assistant',
              content: reply.content || null,
              tool_calls: reply.calls,
            })
            request.watch?.planned?.(
              reply.calls.map(call => ({ id: call.id, text: wordingOf(tools, call) })),
            )
            // In the order written: a later call may use what an earlier one made.
            let ended: { value: unknown } | null = null
            for (const call of reply.calls) {
              request.watch?.running?.(call.id)
              const ran = await runCall(tools, call, request.signal)
              request.watch?.ran?.(call.id, ran.failed)
              toolNames.push(call.function.name)
              if (ran.failed) failed++
              messages.push({ role: 'tool', tool_call_id: call.id, content: ran.content })
              // The answering call ran: the task is done, whatever was written after it.
              if (ran.ended !== undefined) {
                ended = { value: ran.ended }
                break
              }
            }
            if (ended) {
              text = JSON.stringify(ended.value)
              byTool = true
              break
            }
          }
          let problem: string
          // What the log says of it: a check's words name the library, so only that one failed.
          let logged: string
          try {
            const parsed = request.schema.safeParse(parseReply(text))
            const wrong =
              parsed.success && request.check && !byTool && attempt === 1
                ? await request.check(parsed.data)
                : null
            if (parsed.success && wrong === null) {
              const ms = Date.now() - started
              // What was asked and how long it took, never what was said: both
              // sides of the conversation are your library.
              logger.info('model call', {
                task: request.task,
                model,
                ms,
                attempts: attempt,
                requests: tokens.requests,
                tokensIn: tokens.in,
                tokensOut: tokens.out,
                tokensCached: tokens.cached,
                ...(asText ? { json: 'text' } : {}),
                ...(told ? { toldToCall: true } : {}),
                ...(tools.length > 0
                  ? { rounds, toolCalls: called, tools: toolNames, toolErrors: failed }
                  : {}),
              })
              return { value: parsed.data, ms }
            }
            logged = parsed.success ? 'its check failed' : issuesOf(parsed.error)
            problem = parsed.success
              ? (wrong ?? '')
              : `That reply does not match the required JSON schema (${issuesOf(parsed.error)}). Reply again with only the corrected JSON.`
          } catch (caught) {
            // A check that failed for another reason is no repair for the model to make.
            if (!(caught instanceof SyntaxError)) throw caught
            logged = 'the reply was not JSON'
            problem =
              'That reply does not match the required JSON schema (the reply was not JSON). Reply again with only the corrected JSON.'
          }
          logger.warn('model reply did not fit', {
            task: request.task,
            model,
            attempt,
            problem: logged,
          })
          messages.push({ role: 'assistant', content: text }, { role: 'user', content: problem })
        }
        throw new LlmError('invalid', `The model's answer to ${request.task} did not fit, twice`)
      } finally {
        // Ended by a call, failed or stopped: the results it waits for never come.
        if (open !== null) release(open)
      }
    },
  }
}

/** Stands in when no endpoint is set: every call says so. */
export const noLlm: Llm = {
  generate: () =>
    Promise.reject(
      new LlmError('off', 'Smart features are off: set SELFMP3_AI_BASE_URL on the server'),
    ),
}

/**
 * Answers kept against their exact input, for a while.
 *
 * Opening Suggest tags twice should cost one call, and an unchanged library
 * should get the same suggestions back rather than a fresh roll of the dice.
 * In memory: a restart costs one call per question, which is fine.
 */
export class Remembered {
  readonly #entries = new Map<string, { at: number; value: unknown }>()
  constructor(
    private readonly ttlMs = 6 * 60 * 60 * 1000,
    private readonly max = 64,
  ) {}

  static key(...parts: readonly unknown[]): string {
    return sha256(JSON.stringify(parts))
  }

  async get<T>(key: string, make: () => Promise<T>, now = Date.now()): Promise<T> {
    const hit = this.#entries.get(key)
    if (hit && now - hit.at < this.ttlMs) return hit.value as T
    return this.put(key, make, now)
  }

  /** An answer not to give again: the next `get` asks afresh. */
  forget(key: string): void {
    this.#entries.delete(key)
  }

  /** A fresh answer, kept in place of the one before: "write it again". */
  async put<T>(key: string, make: () => Promise<T>, now = Date.now()): Promise<T> {
    const value = await make()
    this.#entries.delete(key)
    this.#entries.set(key, { at: now, value })
    if (this.#entries.size > this.max) {
      const oldest = this.#entries.keys().next().value
      if (oldest !== undefined) this.#entries.delete(oldest)
    }
    return value
  }
}
