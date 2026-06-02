import type { Agent, RunStreamEvent } from '@openai/agents'
import type { WeatherCardPayload } from '../tools/weather'

interface CompletedStreamResult {
  finalOutput: unknown
  newItems: Array<{ toJSON: () => unknown }>
  rawResponses: unknown[]
  state: { usage: unknown }
}

export interface TokenRequestUsage {
  index: number
  endpoint: string
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedTokens: number
  reasoningTokens: number
}

export interface TokenUsageStats {
  requests: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedTokens: number
  reasoningTokens: number
  uncachedInputTokens: number
  byRequest: TokenRequestUsage[]
}

export interface ImageResultPayload {
  /** 图片 URL（gpt-image-2 默认返回 URL） */
  url?: string
  /** 图片 base64 数据（部分模型支持） */
  b64?: string
  size: string
  revisedPrompt?: string
}

export type AgentStreamLine =
  | { type: 'text'; delta: string }
  | { type: 'weather_card'; data: WeatherCardPayload }
  | { type: 'image_result'; data: ImageResultPayload }
  | { type: 'trace_step'; step: TraceStep }
  | { type: 'trace_usage'; usage: TokenUsageStats }
  | { type: 'trace_final'; trace: AgentRunTrace }

export interface TraceStep {
  index: number
  kind: 'tool_call' | 'tool_output' | 'message' | 'model_response' | 'raw_event'
  name: string
  atMs: number
  durationMs?: number
  usage?: unknown
  detail?: unknown
}

export interface AgentRunTrace {
  runId: string
  model: string
  instructions: string
  toolNames: string[]
  startedAt: string
  completedAt: string
  durationMs: number
  input: {
    messages: unknown[]
    agent: { name: string; model: string; instructions: string; tools: string[] }
  }
  output: {
    finalOutput: unknown
    items: unknown[]
  }
  steps: TraceStep[]
  usage: TokenUsageStats
  rawProvider: {
    responses: unknown[]
    streamEvents: unknown[]
  }
}

export function encodeStreamLine(line: AgentStreamLine): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`)
}

export class TraceCollector {
  private readonly runStarted = performance.now()
  private index = 0
  readonly steps: TraceStep[] = []
  readonly streamEvents: unknown[] = []
  private readonly stepStarts = new Map<string, number>()

  recordRunItem(name: string, item: { type: string; toJSON?: () => unknown }): TraceStep {
    const detail = item.toJSON?.() ?? { type: item.type }
    const kind =
      name === 'tool_called'
        ? 'tool_call'
        : name === 'tool_output'
          ? 'tool_output'
          : name === 'message_output_created'
            ? 'message'
            : 'raw_event'

    if (name === 'tool_called') {
      const key = this.toolKey(detail)
      this.stepStarts.set(key, performance.now())
    }

    let durationMs: number | undefined
    if (name === 'tool_output') {
      const key = this.toolKey(detail)
      const started = this.stepStarts.get(key)
      if (started) durationMs = Math.round(performance.now() - started)
    }

    const step: TraceStep = {
      index: ++this.index,
      kind,
      name,
      atMs: Math.round(performance.now() - this.runStarted),
      durationMs,
      detail,
    }
    this.steps.push(step)
    return step
  }

  recordRawModelEvent(event: unknown): TraceStep | undefined {
    const ev = event as { type?: string; response?: { usage?: unknown } }
    if (!ev?.type) return undefined

    if (this.streamEvents.length < 200) {
      this.streamEvents.push(event)
    }

    if (ev.type === 'response.completed' || ev.type === 'response.done') {
      const last = this.steps.at(-1)
      if (last?.kind === 'model_response' && last.name === ev.type) return undefined

      const rawUsage = (ev as { response?: { usage?: unknown } }).response?.usage
      if (rawUsage) this.recordResponseUsage(rawUsage)

      const step: TraceStep = {
        index: ++this.index,
        kind: 'model_response',
        name: ev.type,
        atMs: Math.round(performance.now() - this.runStarted),
        usage: rawUsage,
        detail: event,
      }
      this.steps.push(step)
      return step
    }

    return undefined
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  buildFinalTrace(params: {
    runId: string
    agent: Agent<any, any>
    inputMessages: unknown[]
    streamResult: CompletedStreamResult
  }): AgentRunTrace {
    const completedAt = Date.now()
    const startedAt = completedAt - Math.round(performance.now() - this.runStarted)

    const tools = (params.agent.tools as Array<{ name?: string; type?: string }> | undefined) ?? []
    const toolNames = tools.map((t) => t.name ?? t.type ?? 'unknown')
    const instructions =
      typeof params.agent.instructions === 'string'
        ? params.agent.instructions
        : '[dynamic instructions]'

    return {
      runId: params.runId,
      model: String(params.agent.model),
      instructions,
      toolNames,
      startedAt: new Date(startedAt).toISOString(),
      completedAt: new Date(completedAt).toISOString(),
      durationMs: Math.round(performance.now() - this.runStarted),
      input: {
        messages: params.inputMessages,
        agent: {
          name: params.agent.name,
          model: String(params.agent.model),
          instructions,
          tools: toolNames,
        },
      },
      output: {
        finalOutput: params.streamResult.finalOutput,
        items: (params.streamResult.newItems ?? []).map((item) =>
          typeof item.toJSON === 'function' ? item.toJSON() : item,
        ),
      },
      steps: this.steps,
      usage: buildTokenUsageStats(params.streamResult.state?.usage),
      rawProvider: {
        responses: params.streamResult.rawResponses ?? [],
        streamEvents: this.streamEvents,
      },
    }
  }

  getLiveUsage(): TokenUsageStats {
    return this.liveUsage
  }

  private readonly liveUsage: TokenUsageStats = emptyTokenUsage()

  private recordResponseUsage(raw: unknown) {
    const u = normalizeRawUsage(raw)
    if (!u) return
    this.liveUsage.requests += 1
    this.liveUsage.inputTokens += u.input
    this.liveUsage.outputTokens += u.output
    this.liveUsage.totalTokens += u.total
    this.liveUsage.cachedTokens += u.cached
    this.liveUsage.reasoningTokens += u.reasoning
    this.liveUsage.uncachedInputTokens += Math.max(0, u.input - u.cached)
    this.liveUsage.byRequest.push({
      index: this.liveUsage.byRequest.length + 1,
      endpoint: 'responses.create',
      inputTokens: u.input,
      outputTokens: u.output,
      totalTokens: u.total,
      cachedTokens: u.cached,
      reasoningTokens: u.reasoning,
    })
  }

  private toolKey(detail: unknown): string {
    const d = detail as { rawItem?: { callId?: string; name?: string } }
    return d?.rawItem?.callId ?? d?.rawItem?.name ?? `step-${this.index}`
  }
}

function emptyTokenUsage(): TokenUsageStats {
  return {
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    totalTokens: 0,
    cachedTokens: 0,
    reasoningTokens: 0,
    uncachedInputTokens: 0,
    byRequest: [],
  }
}

function normalizeRawUsage(raw: unknown): {
  input: number
  output: number
  total: number
  cached: number
  reasoning: number
} | null {
  if (!raw || typeof raw !== 'object') return null
  const u = raw as Record<string, unknown>
  const input = num(u.input_tokens ?? u.inputTokens)
  const output = num(u.output_tokens ?? u.outputTokens)
  const total = num(u.total_tokens ?? u.totalTokens) || input + output
  const inDetails = (u.input_tokens_details ?? u.inputTokensDetails) as Record<string, unknown> | undefined
  const outDetails = (u.output_tokens_details ?? u.outputTokensDetails) as Record<string, unknown> | undefined
  return {
    input,
    output,
    total,
    cached: num(inDetails?.cached_tokens ?? inDetails?.cachedTokens),
    reasoning: num(outDetails?.reasoning_tokens ?? outDetails?.reasoningTokens),
  }
}

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

export function buildTokenUsageStats(usage: unknown): TokenUsageStats {
  if (!usage || typeof usage !== 'object') return emptyTokenUsage()

  const u = usage as {
    requests?: number
    inputTokens?: number
    outputTokens?: number
    totalTokens?: number
    requestUsageEntries?: Array<Record<string, unknown>>
  }

  const byRequest: TokenRequestUsage[] = (u.requestUsageEntries ?? []).map((entry, i) => {
    const inDetails = (entry.inputTokensDetails ?? entry.input_tokens_details) as
      | Record<string, unknown>
      | undefined
    const outDetails = (entry.outputTokensDetails ?? entry.output_tokens_details) as
      | Record<string, unknown>
      | undefined
    const input = num(entry.inputTokens ?? entry.input_tokens)
    const cached = num(inDetails?.cached_tokens ?? inDetails?.cachedTokens)
    return {
      index: i + 1,
      endpoint: String(entry.endpoint ?? 'unknown'),
      inputTokens: input,
      outputTokens: num(entry.outputTokens ?? entry.output_tokens),
      totalTokens: num(entry.totalTokens ?? entry.total_tokens) || input + num(entry.outputTokens),
      cachedTokens: cached,
      reasoningTokens: num(outDetails?.reasoning_tokens ?? outDetails?.reasoningTokens),
    }
  })

  const cachedTokens = byRequest.reduce((s, r) => s + r.cachedTokens, 0)
  const reasoningTokens = byRequest.reduce((s, r) => s + r.reasoningTokens, 0)
  const inputTokens = u.inputTokens ?? byRequest.reduce((s, r) => s + r.inputTokens, 0)

  return {
    requests: u.requests ?? byRequest.length,
    inputTokens,
    outputTokens: u.outputTokens ?? byRequest.reduce((s, r) => s + r.outputTokens, 0),
    totalTokens: u.totalTokens ?? inputTokens + (u.outputTokens ?? 0),
    cachedTokens,
    reasoningTokens,
    uncachedInputTokens: Math.max(0, inputTokens - cachedTokens),
    byRequest,
  }
}

export function mergeTokenUsage(a: TokenUsageStats, b: TokenUsageStats): TokenUsageStats {
  return {
    requests: a.requests + b.requests,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    uncachedInputTokens: a.uncachedInputTokens + b.uncachedInputTokens,
    byRequest: [...a.byRequest, ...b.byRequest],
  }
}

export function handleStreamEvent(
  event: RunStreamEvent,
  collector: TraceCollector
): TraceStep | undefined {
  if (event.type === 'run_item_stream_event') {
    return collector.recordRunItem(event.name, event.item)
  }
  if (event.type === 'raw_model_stream_event' && event.data.type === 'model') {
    return collector.recordRawModelEvent(event.data.event)
  }
  return undefined
}
