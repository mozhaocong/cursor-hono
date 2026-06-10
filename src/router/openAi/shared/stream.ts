// ── 流式响应公共工具 ──────────────────────────────────────────────────────────
// 所有 NDJSON 流模块共用的编码、心跳、响应封装

import { encodeStreamLine, emptyTokenUsage } from './protocol'
import type { AgentStreamLine, TokenUsageStats } from './protocol'

export type { AgentStreamLine, TokenUsageStats }
export { emptyTokenUsage }

const _enc = new TextEncoder()

/**
 * 将一行 AgentStreamLine 写入 ReadableStream controller
 */
export function enqueueLine(
  controller: ReadableStreamDefaultController<Uint8Array>,
  line: AgentStreamLine
): void {
  try {
    controller.enqueue(encodeStreamLine(line))
  } catch {
    /* stream already closed (client disconnected) */
  }
}

/**
 * 返回标准 NDJSON 流式 Response（所有流式路由统一使用）
 */
export function ndjsonStreamResponse(stream: ReadableStream<Uint8Array>): Response {
  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
}

/**
 * 启动心跳定时器，每 intervalMs 毫秒向流写一个空行，防止 Bun 10 秒空闲超时。
 * 返回取消函数，在 finally 中调用。
 *
 * @example
 * const stopHeartbeat = startHeartbeat(controller)
 * try { ... } finally { stopHeartbeat(); controller.close() }
 */
export function startHeartbeat(
  controller: ReadableStreamDefaultController<Uint8Array>,
  intervalMs = 5000
): () => void {
  const id = setInterval(() => {
    try { controller.enqueue(_enc.encode('\n')) } catch { /* stream already closed */ }
  }, intervalMs)
  return () => clearInterval(id)
}
