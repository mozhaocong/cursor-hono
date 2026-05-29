import {
  Agent,
  Runner,
  tool,
  handoff,
  user as userMsg,
  assistant as assistantMsg,
} from '@openai/agents'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { configureOpenAIAgents, OPENAI_MODELS } from '../openai'
import {
  encodeStreamLine,
  handleStreamEvent,
  TraceCollector,
  type AgentStreamLine,
} from '../agent/trace'

// ── 工具定义 ──────────────────────────────────────────────────────────────────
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

const getCurrentTimeTool = tool({
  name: 'get_current_time',
  description: '获取当前的日期和时间',
  parameters: z.object({}),
  execute: async () => new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
})

// ── 专家 Agent ────────────────────────────────────────────────────────────────

/** 数学专家：只处理数学计算 */
const mathAgent = new Agent({
  name: '数学专家',
  model: OPENAI_MODELS.chat,
  instructions: `你是数学计算专家，专门处理数学运算和计算问题。
- 用 calculate 工具执行计算
- 用清晰、简洁的中文解释结果
- 只处理数学相关问题`,
  tools: [calculateTool],
})

/** 时间助手：只处理时间/日期问题 */
const timeAgent = new Agent({
  name: '时间助手',
  model: OPENAI_MODELS.chat,
  instructions: `你是时间助手，专门回答时间和日期相关问题。
- 用 get_current_time 工具获取当前时间
- 用简洁的中文回答`,
  tools: [getCurrentTimeTool],
})

// ── 分诊 Agent（入口，负责路由到专家）───────────────────────────────────────
/**
 * 分诊 Agent 是整个 Multi-Agent 的入口。
 * 它通过 handoff 将任务转交给最合适的专家 Agent，
 * 专家处理完后结果直接返回给用户。
 */
const triageAgent = new Agent({
  name: '分诊助手',
  model: OPENAI_MODELS.chat,
  instructions: `你是智能分诊助手，负责将用户问题路由给最合适的专家。

路由规则：
- 涉及数学计算、运算、数值 → 调用 transfer_to_math_expert
- 涉及时间、日期、几点 → 调用 transfer_to_time_assistant
- 其他问题 → 自己用中文简洁回答

重要：识别问题类型后，立即调用对应的 handoff 工具，不要自己尝试回答专家领域的问题。`,
  handoffs: [
    handoff(mathAgent, {
      toolNameOverride: 'transfer_to_math_expert',
      toolDescriptionOverride: '转交给数学专家，处理数学计算、运算、数值相关问题',
    }),
    handoff(timeAgent, {
      toolNameOverride: 'transfer_to_time_assistant',
      toolDescriptionOverride: '转交给时间助手，处理时间查询、日期相关问题',
    }),
  ],
})

export const multiAgentRunner = new Runner()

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

// ── Multi-Agent 流函数 ────────────────────────────────────────────────────────
export async function runMultiAgentStream(
  rawMessages: UIMessage[],
  apiKey: string
): Promise<ReadableStream<Uint8Array>> {
  configureOpenAIAgents(apiKey)
  const runId = randomUUID()

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const history: any[] = rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? userMsg(text) : assistantMsg(text)
    })

  // 始终从分诊助手入口开始
  const streamResult = await multiAgentRunner.run(triageAgent, history, { stream: true })
  const collector = new TraceCollector()

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        for await (const event of streamResult) {
          // 文本增量输出
          if (event.type === 'raw_model_stream_event' && event.data.type === 'output_text_delta') {
            enqueueLine(controller, { type: 'text', delta: event.data.delta })
          }

          // Agent 切换事件：在流中插入切换标记
          if (event.type === 'agent_updated_stream_event') {
            enqueueLine(controller, {
              type: 'text',
              delta: `\n\n> 🔀 **已转交给：${event.agent.name}**\n\n`,
            })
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
          agent: triageAgent,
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
