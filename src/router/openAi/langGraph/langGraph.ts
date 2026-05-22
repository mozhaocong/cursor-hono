import { ChatOpenAI } from '@langchain/openai'
import { StateGraph, MessagesAnnotation, END, START } from '@langchain/langgraph'
import { ToolNode } from '@langchain/langgraph/prebuilt'
import { tool } from '@langchain/core/tools'
import { HumanMessage, AIMessage, BaseMessage } from '@langchain/core/messages'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import { encodeStreamLine, type AgentStreamLine, type TokenUsageStats, type TraceStep } from '../agent/trace'

// ── 工具定义 ──────────────────────────────────────────────────────────────────

const calculateTool = tool(
  async ({ expression }: { expression: string }) => {
    try {
      const sanitized = expression.replace(/[^0-9+\-*/().% ]/g, '')
      // eslint-disable-next-line no-new-func
      const result = new Function(`"use strict"; return (${sanitized})`)()
      return `${expression} = ${result}`
    } catch {
      return `表达式解析失败：${expression}`
    }
  },
  {
    name: 'calculate',
    description: '计算数学表达式，支持加减乘除、幂运算、括号等',
    schema: z.object({
      expression: z.string().describe('数学表达式，例如 "(3 + 5) * 2 ** 3"'),
    }),
  }
)

const getCurrentTimeTool = tool(
  async () => new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' }),
  {
    name: 'get_current_time',
    description: '获取当前的日期和时间',
    schema: z.object({}),
  }
)

const tools = [calculateTool, getCurrentTimeTool]
const toolNode = new ToolNode(tools)

// ── 图节点 ────────────────────────────────────────────────────────────────────

function buildGraph(apiKey: string) {
  const model = new ChatOpenAI({
    model: 'gpt-4o-mini',
    streaming: true,
    openAIApiKey: apiKey,
    configuration: { apiKey },
  }).bindTools(tools)

  async function callAgent(state: typeof MessagesAnnotation.State) {
    const response = await model.invoke(state.messages)
    return { messages: [response] }
  }

  function shouldContinue(state: typeof MessagesAnnotation.State): string {
    const lastMessage = state.messages.at(-1) as AIMessage
    if (lastMessage.tool_calls && lastMessage.tool_calls.length > 0) {
      return 'tools'
    }
    return END
  }

  const workflow = new StateGraph(MessagesAnnotation)
    .addNode('agent', callAgent)
    .addNode('tools', toolNode)
    .addEdge(START, 'agent')
    .addConditionalEdges('agent', shouldContinue, ['tools', END])
    .addEdge('tools', 'agent')

  return workflow.compile()
}

// ── 类型定义 ──────────────────────────────────────────────────────────────────

export interface UIMessage {
  role: 'user' | 'assistant' | 'system'
  parts: { type: string; text?: string }[]
}

function extractText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}

function toBaseMessages(rawMessages: UIMessage[]): BaseMessage[] {
  return rawMessages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => {
      const text = extractText(m)
      return m.role === 'user' ? new HumanMessage(text) : new AIMessage(text)
    })
}

function enqueueLine(
  controller: ReadableStreamDefaultController<Uint8Array>,
  line: AgentStreamLine
) {
  controller.enqueue(encodeStreamLine(line))
}

function emptyUsage(): TokenUsageStats {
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

// ── LangGraph 流函数 ──────────────────────────────────────────────────────────

export async function runLangGraphStream(
  rawMessages: UIMessage[],
  apiKey: string
): Promise<ReadableStream<Uint8Array>> {
  const graph = buildGraph(apiKey)
  const runId = randomUUID()
  const startedAt = new Date().toISOString()
  const runStartedMs = performance.now()

  const messages = toBaseMessages(rawMessages)
  const input = { messages }

  const usage = emptyUsage()
  const steps: TraceStep[] = []
  const rawEvents: unknown[] = []
  let stepIndex = 0
  const toolStartTimes = new Map<string, number>()
  let finalText = ''

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      try {
        const eventStream = graph.streamEvents(input, {
          version: 'v2',
          runId,
        })

        for await (const event of eventStream) {
          if (rawEvents.length < 200) rawEvents.push(event)

          const { event: eventName, data, name, run_id } = event as {
            event: string
            data: Record<string, unknown>
            name: string
            run_id: string
          }

          // ── 文本增量 ──────────────────────────────────────────────────────
          if (eventName === 'on_chat_model_stream') {
            const chunk = data.chunk as { content?: string | { type: string; text: string }[] }
            let delta = ''
            if (typeof chunk?.content === 'string') {
              delta = chunk.content
            } else if (Array.isArray(chunk?.content)) {
              for (const part of chunk.content) {
                if (part.type === 'text') delta += part.text
              }
            }
            if (delta) {
              finalText += delta
              enqueueLine(controller, { type: 'text', delta })
            }
          }

          // ── 模型调用结束（获取 usage）───────────────────────────────────
          if (eventName === 'on_chat_model_end') {
            const output = data.output as {
              usage_metadata?: {
                input_tokens?: number
                output_tokens?: number
                total_tokens?: number
              }
            }
            const meta = output?.usage_metadata
            if (meta) {
              const inputTokens = meta.input_tokens ?? 0
              const outputTokens = meta.output_tokens ?? 0
              const totalTokens = meta.total_tokens ?? (inputTokens + outputTokens)
              usage.requests += 1
              usage.inputTokens += inputTokens
              usage.outputTokens += outputTokens
              usage.totalTokens += totalTokens
              usage.byRequest.push({
                index: usage.requests,
                endpoint: 'chat',
                inputTokens,
                outputTokens,
                totalTokens,
                cachedTokens: 0,
                reasoningTokens: 0,
              })

              const modelStep: TraceStep = {
                index: ++stepIndex,
                kind: 'model_response',
                name: 'on_chat_model_end',
                atMs: Math.round(performance.now() - runStartedMs),
                usage: meta,
                detail: { usage: meta },
              }
              steps.push(modelStep)
              enqueueLine(controller, { type: 'trace_step', step: modelStep })
              enqueueLine(controller, { type: 'trace_usage', usage: { ...usage } })
            }
          }

          // ── 工具调用开始 ──────────────────────────────────────────────────
          if (eventName === 'on_tool_start') {
            const toolName = name || 'unknown_tool'
            toolStartTimes.set(run_id, performance.now())

            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_call',
              name: toolName,
              atMs: Math.round(performance.now() - runStartedMs),
              detail: { input: data.input },
            }
            steps.push(step)
            enqueueLine(controller, { type: 'trace_step', step })
          }

          // ── 工具调用结束 ──────────────────────────────────────────────────
          if (eventName === 'on_tool_end') {
            const toolName = name || 'unknown_tool'
            const started = toolStartTimes.get(run_id)
            const durationMs = started ? Math.round(performance.now() - started) : undefined

            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_output',
              name: toolName,
              atMs: Math.round(performance.now() - runStartedMs),
              durationMs,
              detail: { output: data.output },
            }
            steps.push(step)
            enqueueLine(controller, { type: 'trace_step', step })
          }
        }

        // ── 构建最终 trace ────────────────────────────────────────────────
        const completedAt = new Date().toISOString()
        const durationMs = Math.round(performance.now() - runStartedMs)

        enqueueLine(controller, {
          type: 'trace_final',
          trace: {
            runId,
            model: 'gpt-4o-mini',
            instructions: `你是一个 LangGraph ReAct 智能助手，通过图节点循环执行 agent 和 tools。`,
            toolNames: tools.map((t) => t.name),
            startedAt,
            completedAt,
            durationMs,
            input: {
              messages,
              agent: {
                name: 'LangGraph ReAct Agent',
                model: 'gpt-4o-mini',
                instructions: 'ReAct Agent built with LangGraph StateGraph',
                tools: tools.map((t) => t.name),
              },
            },
            output: {
              finalOutput: finalText,
              items: [],
            },
            steps,
            usage,
            rawProvider: {
              responses: [],
              streamEvents: rawEvents,
            },
          },
        })
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        enqueueLine(controller, { type: 'text', delta: `\n\n[错误] ${message}` })
      } finally {
        controller.close()
      }
    },
  })
}
