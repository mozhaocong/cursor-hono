import { Hono } from 'hono'
import { streamText, generateText, convertToModelMessages, type ModelMessage } from 'ai'
import { openai } from '@ai-sdk/openai'

const app = new Hono()

// ── Token 估算 ────────────────────────────────────────────────────────────────
// 中/日/韩字符 ≈ 1 token；ASCII ≈ 0.25 token；每条消息有约 4 token 的格式开销
function estimateTokens(text: string): number {
  let n = 4
  for (const ch of text) {
    n += ch.charCodeAt(0) > 127 ? 1 : 0.25
  }
  return Math.ceil(n)
}

function messageTokens(msg: ModelMessage): number {
  const content =
    typeof msg.content === 'string'
      ? msg.content
      : Array.isArray(msg.content)
        ? msg.content.map((p) => ('text' in p ? (p as { text: string }).text : '')).join('')
        : ''
  return estimateTokens(content)
}

// ── 上下文优化 ────────────────────────────────────────────────────────────────
// 给历史消息预留 6000 token；其中 65% 留给近期对话，35% 留给摘要
const HISTORY_BUDGET = 6_000
const RECENT_RATIO = 0.65

async function optimizeContext(messages: ModelMessage[]): Promise<ModelMessage[]> {
  const total = messages.reduce((s, m) => s + messageTokens(m), 0)

  // 未超出预算，直接返回
  if (total <= HISTORY_BUDGET) return messages

  // 从最新消息往前收集，直到填满近期预算
  const recentBudget = Math.floor(HISTORY_BUDGET * RECENT_RATIO)
  const recent: ModelMessage[] = []
  let used = 0

  for (let i = messages.length - 1; i >= 0; i--) {
    const t = messageTokens(messages[i])
    if (used + t > recentBudget) break
    recent.unshift(messages[i])
    used += t
  }

  const old = messages.slice(0, messages.length - recent.length)
  if (old.length === 0) return messages

  // 将被裁剪的旧消息压缩成一条摘要
  const { text: summary } = await generateText({
    model: openai('gpt-4o-mini'),
    maxOutputTokens: 300,
    messages: [
      {
        role: 'system',
        content:
          '请将下方对话压缩为不超过 200 字的摘要，保留关键问题、结论和重要细节，供后续对话参考。',
      },
      ...old,
    ],
  })

  const summaryMsg: ModelMessage = {
    role: 'system',
    content: `【历史摘要（已压缩 ${old.length} 条消息，约 ${total - used} tokens）】\n${summary}`,
  }

  return [summaryMsg, ...recent]
}

// ── 路由 ──────────────────────────────────────────────────────────────────────
app.post('/openAi/chat', async (c) => {
  const { messages } = await c.req.json()

  const modelMessages = await convertToModelMessages(messages)
  const optimized = await optimizeContext(modelMessages)

  const result = streamText({
    model: openai('gpt-5.4-mini'), //便宜模型
    // model: openai('gpt-5.4'), // 原生模型 贵的
    messages: optimized,
  })

  return result.toTextStreamResponse()
})

export default app
