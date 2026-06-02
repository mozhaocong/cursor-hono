// 图片生成图（Image Generation Graph）
// 两节点管道：enhance → generate → END
//
// enhance  — LLM 将用户的中文描述优化为专业的英文图片提示词（流式输出）
// generate — 调用 gpt-image-2 API 生成图片，结果以 image_result 流行推送给前端

import { ChatOpenAI } from '@langchain/openai'
import { StateGraph, StateSchema, MessagesValue, END, START } from '@langchain/langgraph'
import { HumanMessage, AIMessage, BaseMessage } from '@langchain/core/messages'
import { z } from 'zod'
import { randomUUID } from 'crypto'
import {
  encodeStreamLine,
  type AgentStreamLine,
  type TokenUsageStats,
  type TraceStep,
} from '../agent/trace'
import { createOpenAIClient } from '../openai'

// ── 状态定义 ──────────────────────────────────────────────────────────────────

const GraphState = new StateSchema({
  messages: MessagesValue,
  // enhance 节点写入：优化后的英文图片提示词
  enhancedPrompt: z.string().default(''),
  // 请求参数（从 input 传入，不可变）
  imageSize: z.string().default('1024x1024'),
  imageQuality: z.string().default('medium'),
})

// ── 节点系统提示 ──────────────────────────────────────────────────────────────

const ENHANCE_SYSTEM = `You are an expert AI image prompt engineer.
The user will describe an image in Chinese or English.
Your task is to rewrite it into a high-quality English prompt optimized for gpt-image-2.

Requirements:
- Output ONLY the English prompt, no explanations or extra text
- Be specific and vivid: describe subject, style, lighting, composition, colors, texture
- Include relevant artistic style (photorealistic, illustration, oil painting, etc.)
- Length: 80–150 words`

// ── 图构建 ────────────────────────────────────────────────────────────────────

function buildGraph(apiKey: string) {
  const llm = new ChatOpenAI({
    model: 'gpt-4o-mini',
    streaming: true,
    openAIApiKey: apiKey,
    configuration: {
      apiKey,
      // 使用与其他功能相同的代理地址（若配置了 OPENAI_BASE_URL）
      ...(process.env.OPENAI_BASE_URL ? { baseURL: process.env.OPENAI_BASE_URL } : {}),
    },
  })

  // enhance 节点：将用户描述优化为专业图片提示词，文本流式输出到前端
  async function enhanceNode(state: typeof GraphState.State) {
    const userInput = (state.messages.at(-1)?.content as string) ?? ''
    const response = await llm.invoke([
      { role: 'system', content: ENHANCE_SYSTEM },
      { role: 'user', content: userInput },
    ])
    const enhancedPrompt = typeof response.content === 'string' ? response.content.trim() : ''
    return { enhancedPrompt }
  }

  // generate 节点：调用 gpt-image-2 生成图片
  // gpt-image-2 不支持 response_format 参数，默认返回 URL
  async function generateNode(state: typeof GraphState.State) {
    const openai = createOpenAIClient(apiKey)

    const response = await openai.images.generate({
      model: 'gpt-image-2',
      prompt: state.enhancedPrompt,
      n: 1,
      size: state.imageSize as '1024x1024' | '1024x1536' | '1536x1024' | 'auto',
      quality: state.imageQuality as 'low' | 'medium' | 'high' | 'auto',
    })

    console.log('[imageGraph] gpt-image-2 raw response:', JSON.stringify({
      created: response.created,
      dataLength: response.data?.length,
      dataKeys: response.data?.[0] ? Object.keys(response.data[0]) : [],
      url: response.data[0]?.url,
      b64_json_length: (response.data[0] as { b64_json?: string })?.b64_json?.length,
    }, null, 2))

    const imageUrl = response.data[0]?.url ?? ''
    const b64Json = (response.data[0] as { b64_json?: string })?.b64_json ?? ''
    const revisedPrompt = (response.data[0] as { revised_prompt?: string })?.revised_prompt
      ?? state.enhancedPrompt

    return {
      messages: [
        new AIMessage(
          JSON.stringify({ __imageResult: true, url: imageUrl, b64: b64Json, revisedPrompt, size: state.imageSize })
        ),
      ],
    }
  }

  // 线性管道：enhance → generate → END
  const workflow = new StateGraph(GraphState)
    .addNode('enhance', enhanceNode)
    .addNode('generate', generateNode)
    .addEdge(START, 'enhance')
    .addEdge('enhance', 'generate')
    .addEdge('generate', END)

  return workflow.compile()
}

// ── 工具函数 ──────────────────────────────────────────────────────────────────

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

// ── 流式函数（对外暴露）────────────────────────────────────────────────────────

export interface ImageGraphOptions {
  size?: '1024x1024' | '1024x1536' | '1536x1024' | 'auto'
  quality?: 'low' | 'medium' | 'high' | 'auto'
}

export async function runImageGraphStream(
  rawMessages: UIMessage[],
  apiKey: string,
  options: ImageGraphOptions = {}
): Promise<ReadableStream<Uint8Array>> {
  const { size = '1024x1024', quality = 'medium' } = options

  const graph = buildGraph(apiKey)
  const runId = randomUUID()
  const startedAt = new Date().toISOString()
  const runStartedMs = performance.now()

  const messages = toBaseMessages(rawMessages)
  // 通过 input 将图片参数注入初始状态
  const input = { messages, imageSize: size, imageQuality: quality }

  const usage = emptyUsage()
  const steps: TraceStep[] = []
  const rawEvents: unknown[] = []
  let stepIndex = 0
  const nodeStartTimes = new Map<string, number>()
  // enhance 节点的流式文本（作为 finalText 记录到 trace）
  let enhancedPromptText = ''

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      // 每 5 秒发一个空行保活，防止 Bun 默认 10 秒空闲超时（图片生成通常需要 20-60 秒）
      const enc = new TextEncoder()
      const heartbeat = setInterval(() => {
        try { controller.enqueue(enc.encode('\n')) } catch { /* 流已关闭 */ }
      }, 5000)

      try {
        const eventStream = graph.streamEvents(input, { version: 'v2', runId })

        for await (const event of eventStream) {
          const {
            event: eventName,
            data,
            name,
            run_id,
            metadata,
          } = event as {
            event: string
            data: Record<string, unknown>
            name: string
            run_id: string
            metadata?: Record<string, unknown>
          }

          const currentNode = (metadata?.langgraph_node as string) ?? ''

          // ── enhance 节点的文本流式输出（优化后的提示词）────────────────────
          if (eventName === 'on_chat_model_stream' && currentNode === 'enhance') {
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
              enhancedPromptText += delta
              enqueueLine(controller, { type: 'text', delta })
            }
          }

          // ── LLM 调用结束（token 用量统计）────────────────────────────────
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
              const totalTokens = meta.total_tokens ?? inputTokens + outputTokens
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
                name: 'enhance · 提示词优化',
                atMs: Math.round(performance.now() - runStartedMs),
                usage: meta,
                detail: { usage: meta },
              }
              steps.push(modelStep)
              enqueueLine(controller, { type: 'trace_step', step: modelStep })
              enqueueLine(controller, { type: 'trace_usage', usage: { ...usage } })
            }
          }

          // ── 图节点开始执行 ────────────────────────────────────────────────
          if (eventName === 'on_chain_start' && ['enhance', 'generate'].includes(name)) {
            nodeStartTimes.set(run_id, performance.now())
            const label = name === 'enhance' ? '提示词优化' : '图片生成'
            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_call',
              name: `${label}（${name}）`,
              atMs: Math.round(performance.now() - runStartedMs),
              detail: { node: name, size, quality },
            }
            steps.push(step)
            enqueueLine(controller, { type: 'trace_step', step })
          }

          // ── 图节点执行完成 ────────────────────────────────────────────────
          if (eventName === 'on_chain_end' && ['enhance', 'generate'].includes(name)) {
            const started = nodeStartTimes.get(run_id)
            const durationMs = started ? Math.round(performance.now() - started) : undefined
            const label = name === 'enhance' ? '提示词优化' : '图片生成'

            if (name === 'generate') {
              // 从 generate 节点输出里提取图片数据并推送给前端
              // data.output 是节点返回的状态更新，包含 messages 数组
              const output = data.output as { messages?: { content?: string }[] }
              const lastMsg = output?.messages?.at(-1)
              console.log('[imageGraph] on_chain_end generate data keys:', Object.keys(data ?? {}))
              console.log('[imageGraph] on_chain_end generate output keys:', Object.keys(data.output ?? {}))
              console.log('[imageGraph] on_chain_end lastMsg content (first 200 chars):', String(lastMsg?.content ?? '').slice(0, 200))
              if (lastMsg?.content) {
                try {
                  const parsed = JSON.parse(lastMsg.content as string) as {
                    __imageResult?: boolean
                    url?: string
                    b64?: string
                    revisedPrompt?: string
                    size?: string
                  }
                  console.log('[imageGraph] parsed image result:', {
                    __imageResult: parsed.__imageResult,
                    hasUrl: !!parsed.url,
                    hasB64: !!parsed.b64,
                    b64Length: parsed.b64?.length,
                    urlPreview: parsed.url?.slice(0, 80),
                    revisedPrompt: parsed.revisedPrompt?.slice(0, 60),
                  })
                  if (parsed.__imageResult && (parsed.url || parsed.b64)) {
                    enqueueLine(controller, {
                      type: 'image_result',
                      data: {
                        url: parsed.url,
                        b64: parsed.b64,
                        size: parsed.size ?? size,
                        revisedPrompt: parsed.revisedPrompt,
                      },
                    })
                  }
                } catch {
                  // 解析失败则跳过
                }
              }

              // rawEvents 不保存大体积图片数据
              if (rawEvents.length < 200) {
                rawEvents.push({ ...event, data: { output: '[image data omitted]' } })
              }
            } else {
              if (rawEvents.length < 200) rawEvents.push(event)
            }

            const step: TraceStep = {
              index: ++stepIndex,
              kind: 'tool_output',
              name: `${label}（${name}）完成`,
              atMs: Math.round(performance.now() - runStartedMs),
              durationMs,
              detail: { node: name },
            }
            steps.push(step)
            enqueueLine(controller, { type: 'trace_step', step })
            continue
          }

          // 默认保存原始事件（非 generate 节点）
          if (rawEvents.length < 200 && name !== 'generate') {
            rawEvents.push(event)
          }
        }

        // ── 汇总 trace ────────────────────────────────────────────────────
        const completedAt = new Date().toISOString()
        const durationMs = Math.round(performance.now() - runStartedMs)

        enqueueLine(controller, {
          type: 'trace_final',
          trace: {
            runId,
            model: 'gpt-image-2',
            instructions: '图片生成图：优化提示词 → gpt-image-2 生成',
            toolNames: ['enhance', 'generate'],
            startedAt,
            completedAt,
            durationMs,
            input: {
              messages,
              agent: {
                name: 'ImageGraph',
                model: 'gpt-image-2',
                instructions: 'enhance prompt → gpt-image-2 generate',
                tools: ['enhance', 'generate'],
              },
            },
            output: {
              finalOutput: enhancedPromptText,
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
        clearInterval(heartbeat)
        controller.close()
      }
    },
  })
}
