import {
  createAgentOpenAIClient,
  formatStreamErrorMessage,
  getAgentApiKey,
  getChatModelId,
} from '../openai'
import { optimizeContext, type ChatMessage } from './context'

interface UIMessagePart {
  type: string
  text?: string
}

export interface UIMessage {
  role: 'user' | 'assistant' | 'system'
  parts: UIMessagePart[]
}

function extractText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is UIMessagePart & { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}

function toOpenAIMessages(rawMessages: UIMessage[]): ChatMessage[] {
  return rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system')
    .map((m) => ({
      role: m.role,
      content: extractText(m),
    }))
}

export async function runChatStream(
  rawMessages: UIMessage[],
  apiKey: string,
): Promise<ReadableStream<Uint8Array>> {
  const openai = createAgentOpenAIClient(apiKey || getAgentApiKey())
  const messages = toOpenAIMessages(rawMessages)
  const optimized = await optimizeContext(messages, openai)

  const stream = await openai.chat.completions.create({
    model: getChatModelId(),
    messages: optimized,
    stream: true,
  })

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder()
      try {
        for await (const chunk of stream) {
          const delta = chunk.choices[0]?.delta?.content
          if (delta) controller.enqueue(encoder.encode(delta))
        }
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err)
        controller.enqueue(encoder.encode(`\n\n[错误] ${formatStreamErrorMessage(raw)}`))
      } finally {
        controller.close()
      }
    },
  })
}
