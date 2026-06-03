// ── NDJSON 流协议：通用类型、编码函数、基础工具 ─────────────────────────────────
// 所有业务模块（agent / langGraph / imageGraph / ragGraph / chat 等）
// 应从这里 import，不应跨业务模块互相引用。
//
// agent/trace.ts 中的 @openai/agents 专用部分（TraceCollector 等）仍在各自模块，
// 但所有公共类型均在此处定义，以避免业务模块互相依赖。

import type { WeatherCardPayload } from '../tools/weather'

// ── Token 用量统计 ────────────────────────────────────────────────────────────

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

// ── 图片结果 ──────────────────────────────────────────────────────────────────

export interface ImageResultPayload {
  /** 图片 URL（gpt-image-2 默认返回 URL） */
  url?: string
  /** 图片 base64 数据（部分模型支持） */
  b64?: string
  size: string
  revisedPrompt?: string
}

// ── Trace 步骤与完整 Trace ────────────────────────────────────────────────────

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

// ── NDJSON 流事件联合类型 ──────────────────────────────────────────────────────

export type AgentStreamLine =
  | { type: 'text'; delta: string }
  | { type: 'weather_card'; data: WeatherCardPayload }
  | { type: 'image_result'; data: ImageResultPayload }
  | { type: 'trace_step'; step: TraceStep }
  | { type: 'trace_usage'; usage: TokenUsageStats }
  | { type: 'trace_final'; trace: AgentRunTrace }

// ── 编码函数 ──────────────────────────────────────────────────────────────────

/** 将一行 AgentStreamLine 编码为 UTF-8 换行结尾的字节 */
export function encodeStreamLine(line: AgentStreamLine): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(line)}\n`)
}

// ── 基础工具 ──────────────────────────────────────────────────────────────────

/** 返回初始化为零的 TokenUsageStats 对象 */
export function emptyTokenUsage(): TokenUsageStats {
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
