import type OpenAI from 'openai'
import { OPENAI_MODELS } from '../openai'

export type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam

function messageContent(msg: ChatMessage): string {
  const { content } = msg
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((p) => ('text' in p && typeof p.text === 'string' ? p.text : ''))
    .join('')
}

// 中/日/韩字符 ≈ 1 token；ASCII ≈ 0.25 token；每条消息约 4 token 格式开销
export function estimateTokens(text: string): number {
  let n = 4
  for (const ch of text) {
    n += ch.charCodeAt(0) > 127 ? 1 : 0.25
  }
  return Math.ceil(n)
}

export function messageTokens(msg: ChatMessage): number {
  return estimateTokens(messageContent(msg))
}

// 给历史消息预留 6000 token；其中 65% 留给近期对话，35% 留给摘要
const HISTORY_BUDGET = 6_000
const RECENT_RATIO = 0.65

export async function optimizeContext(
  messages: ChatMessage[],
  openai: OpenAI,
): Promise<ChatMessage[]> {
  const total = messages.reduce((s, m) => s + messageTokens(m), 0)

  if (total <= HISTORY_BUDGET) return messages

  const recentBudget = Math.floor(HISTORY_BUDGET * RECENT_RATIO)
  const recent: ChatMessage[] = []
  let used = 0

  for (let i = messages.length - 1; i >= 0; i--) {
    const t = messageTokens(messages[i])
    if (used + t > recentBudget) break
    recent.unshift(messages[i])
    used += t
  }

  const old = messages.slice(0, messages.length - recent.length)
  if (old.length === 0) return messages

  const completion = await openai.chat.completions.create({
    model: OPENAI_MODELS.summary,
    max_tokens: 300,
    messages: [
      {
        role: 'system',
        content: '请将下方对话压缩为不超过 200 字的摘要，保留关键问题、结论和重要细节，供后续对话参考。',
      },
      ...old,
    ],
  })

  const summary = completion.choices[0]?.message?.content ?? ''

  const summaryMsg: ChatMessage = {
    role: 'system',
    content: `【历史摘要（已压缩 ${old.length} 条消息，约 ${total - used} tokens）】\n${summary}`,
  }

  return [summaryMsg, ...recent]
}
