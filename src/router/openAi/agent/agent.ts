import {
  Agent,
  Runner,
  tool,
  user as userMsg,
  assistant as assistantMsg,
  setDefaultOpenAIKey,
  webSearchTool,
} from '@openai/agents'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { encodeStreamLine, handleStreamEvent, TraceCollector, type AgentStreamLine } from './trace'

// gpt-5.5 带工具调用必须使用 Responses API（Chat Completions 会 400）

// ── 工具定义 ──────────────────────────────────────────────────────────────────
const getCurrentTimeTool = tool({
  name: 'get_current_time',
  description: '获取当前的日期和时间',
  parameters: z.object({}),
  execute: async () => {
    console.log('getCurrentTimeTool 查询时间')
    return new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
  },
})

const calculateTool = tool({
  name: 'calculate',
  description: '计算数学表达式，支持加减乘除、幂运算、括号等',
  parameters: z.object({
    expression: z.string().describe('数学表达式，例如 "(3 + 5) * 2 ** 3"'),
  }),
  execute: async ({ expression }) => {
    try {
      const sanitized = expression.replace(/[^0-9+\-*/().% ]/g, '')
      // eslint-disable-next-line no-new-func
      const result = new Function(`"use strict"; return (${sanitized})`)()
      return `${expression} = ${result}`
    } catch {
      return `表达式解析失败：${expression}`
    }
  },
})

const webSearch = webSearchTool({ externalWebAccess: true })

// ── Agent & Runner ─────────────────────────────────────────────────────────────
export const assistantAgent = new Agent({
  name: 'SmartAssistant',
  model: 'gpt-5.4-mini',
  // model: 'gpt-5.5',
  instructions: `你是一个智能助手，具备以下工具能力：
- 查询当前时间（get_current_time）
- 计算数学表达式（calculate）
- 联网搜索实时信息（web_search）

使用规则：
1. 需要时主动调用工具，不要凭记忆猜测时间、天气或新闻
2. 用户问天气、股价、新闻、政策等实时信息时，必须调用 web_search 查询后再回答
3. 搜索时用简洁关键词，例如「广州 今天 天气」
4. 基于搜索结果组织回答，可注明信息来自联网检索；查不到时如实说明
5. 可以在一次回复中多次调用不同工具
6. 最终用清晰自然的中文回答用户`,
  tools: [getCurrentTimeTool, calculateTool, webSearch],
})

export const runner = new Runner()

// ── 类型定义 ──────────────────────────────────────────────────────────────────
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

function enqueueLine(
  controller: ReadableStreamDefaultController<Uint8Array>,
  line: AgentStreamLine
) {
  controller.enqueue(encodeStreamLine(line))
}

// ── 核心流函数（NDJSON：text + trace_step + trace_final）────────────────────
export async function runAgentStream(
  rawMessages: UIMessage[],
  apiKey: string
): Promise<ReadableStream<Uint8Array>> {
  setDefaultOpenAIKey(apiKey)
  const runId = randomUUID()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const history: any[] = rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? userMsg(text) : assistantMsg(text)
    })

  const streamResult = await runner.run(assistantAgent, history, { stream: true })
  const collector = new TraceCollector()

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of streamResult) {
          if (event.type === 'raw_model_stream_event' && event.data.type === 'output_text_delta') {
            enqueueLine(controller, { type: 'text', delta: event.data.delta })
          }

          const step = handleStreamEvent(event, collector)
          if (step) {
            enqueueLine(controller, { type: 'trace_step', step })
            if (step.kind === 'model_response') {
              enqueueLine(controller, { type: 'trace_usage', usage: collector.getLiveUsage() })
            }
          }
        }

        await streamResult.completed

        const trace = collector.buildFinalTrace({
          runId,
          agent: assistantAgent,
          inputMessages: history,
          streamResult,
        })
        enqueueLine(controller, { type: 'trace_final', trace })

        if (streamResult.error) {
          const message =
            streamResult.error instanceof Error
              ? streamResult.error.message
              : String(streamResult.error)
          enqueueLine(controller, { type: 'text', delta: `\n\n[错误] ${message}` })
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        enqueueLine(controller, { type: 'text', delta: `\n\n[错误] ${message}` })
      } finally {
        controller.close()
      }
    },
  })
}
