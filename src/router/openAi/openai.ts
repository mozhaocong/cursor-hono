import OpenAI from 'openai'
import {
  setDefaultOpenAIClient,
  setDefaultOpenAIKey,
  setOpenAIAPI,
  setTracingDisabled,
} from '@openai/agents'

/** OpenAI API Key（来自环境变量 OPENAI_API_KEY） */
export function getOpenAIApiKey(): string {
  return process.env.OPENAI_API_KEY ?? ''
}

/** OpenAI 兼容接口 Base URL（来自环境变量 OPENAI_BASE_URL，需以 /v1 结尾） */
export function getOpenAIBaseURL(): string | undefined {
  const url = process.env.OPENAI_BASE_URL?.trim()
  return url || undefined
}

/**
 * Agent / Chat 对话用的 Base URL。
 * 可与 OPENAI_BASE_URL 分离：例如对话走官方/其它网关，QuickRouter 仅给 quickrouter 联网搜索用。
 */
export function getAgentBaseURL(): string | undefined {
  const agent = process.env.OPENAI_AGENT_BASE_URL?.trim()
  if (agent) return agent
  return getOpenAIBaseURL()
}

/** Agent / Chat 用的 API Key（可由 OPENAI_AGENT_API_KEY 单独配置） */
export function getAgentApiKey(): string {
  return process.env.OPENAI_AGENT_API_KEY?.trim() || getOpenAIApiKey()
}

/** 模型系列：gpt = OpenAI GPT 系列；qwen = 通义 / DashScope 系列 */
export type ModelProvider = 'gpt' | 'qwen'

/** 各系列的默认模型（按用途拆分） */
export const MODEL_PRESETS = {
  gpt: {
    chat: 'gpt-5.4-mini',
    summary: 'gpt-4o-mini',
    graph: 'gpt-4o-mini',
    embedding: 'text-embedding-3-small',
  },
  qwen: {
    chat: 'qwen-plus',
    summary: 'qwen-turbo',
    graph: 'qwen-plus',
    embedding: 'text-embedding-v3',
  },
} as const

export type OpenAIModelSet = (typeof MODEL_PRESETS)[ModelProvider]
export type OpenAIModelName = OpenAIModelSet[keyof OpenAIModelSet]

/**
 * 解析当前使用的模型系列。
 * 优先级：OPENAI_MODEL_PROVIDER > Base URL 自动推断 > 默认 gpt
 */
export function getModelProvider(): ModelProvider {
  const explicit = process.env.OPENAI_MODEL_PROVIDER?.trim().toLowerCase()
  if (explicit === 'gpt' || explicit === 'qwen') return explicit

  const base = getOpenAIBaseURL() ?? ''
  if (/dashscope|aliyuncs/i.test(base)) return 'qwen'

  return 'gpt'
}

/** 当前是否使用 GPT 模型系列 */
export function isUsingGptModels(): boolean {
  return getModelProvider() === 'gpt'
}

/** 当前是否使用非 GPT 系列（如 Qwen），与是否配置 OPENAI_BASE_URL 无关 */
export function isThirdPartyOpenAI(): boolean {
  return !isUsingGptModels()
}

/** 是否支持 OpenAI Hosted Tools（如 web_search，仅官方 API + GPT 系列） */
export function supportsOpenAIHostedTools(): boolean {
  return isUsingGptModels() && !getAgentBaseURL()
}

/** 是否使用 QuickRouter 内置联网搜索（gpt-4o-search-preview + web_search_options） */
export function isQuickRouterProvider(): boolean {
  const base = getOpenAIBaseURL() ?? ''
  return /quickrouter/i.test(base)
}

/** 将 OpenAI 兼容接口的错误响应转为可读中文提示 */
export function formatOpenAICompatError(status: number, body: string): string {
  let message = body
  try {
    const json = JSON.parse(body) as { error?: { message?: string } }
    if (json.error?.message) message = json.error.message
  } catch {
    /* 非 JSON 则使用原始文本 */
  }

  if (status === 403 && /quota|额度|余额/i.test(message)) {
    return 'API 账户额度不足（user quota is not enough），请在 QuickRouter 控制台充值或检查套餐用量后重试。'
  }
  if (status === 401) {
    return `API Key 无效或未授权（401）：请检查 .env 中的 OPENAI_API_KEY。`
  }

  const friendly = formatKnownGatewayMessage(message, status)
  if (friendly) return friendly

  return `API 请求失败（${status}）：${message}`
}

/** 将 Agent / Chat 流中的原始错误文案转为可读中文说明 */
export function formatStreamErrorMessage(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return '未知错误'

  const statusMatch = trimmed.match(/API 请求失败（(\d+)）：(.+)/s)
  if (statusMatch) {
    const friendly = formatKnownGatewayMessage(statusMatch[2], Number(statusMatch[1]))
    if (friendly) return friendly
  }

  if (/401/.test(trimmed) && /api\s*key/i.test(trimmed)) {
    return 'API Key 无效或未授权（401）：请检查 hono/.env 与 openAI-mcp/.env 中的 OPENAI_API_KEY、OPENAI_BASE_URL 是否一致且有效。'
  }

  const friendly = formatKnownGatewayMessage(trimmed)
  if (friendly) return friendly

  return trimmed
}

/** 是否为 QuickRouter 等网关的敏感词拦截 */
export function isSensitiveWordsError(message: string): boolean {
  return /sensitive words detected/i.test(message)
}

function formatKnownGatewayMessage(message: string, status?: number): string | null {
  if (isSensitiveWordsError(message)) {
    const id = message.match(/request id:\s*(\S+)/i)?.[1]
    return [
      '网关内容安全拦截（sensitive words detected）：',
      'QuickRouter 对本次请求做了敏感词检测未通过。可能来自：你的提问、对话历史、或联网搜索/工具返回的正文。',
      '常见原因：Tavily 新闻全文作为工具结果送回 QuickRouter 主模型时被拦。',
      '若已配置 WEB_SEARCH_PROVIDER 为 tavily 且为 GPT 模型，系统会自动尝试 QuickRouter 联网搜索兜底一次。',
      '仍失败可：开新对话；或设置 OPENAI_AGENT_BASE_URL 为其它网关；或联系 QuickRouter（request id 见下）。',
      id ? `request id: ${id}` : '',
    ]
      .filter(Boolean)
      .join('')
  }

  if (status === 403 && /quota|额度|余额/i.test(message)) {
    return 'API 账户额度不足，请在 QuickRouter 控制台充值或检查套餐用量后重试。'
  }

  return null
}

/** 当前生效的模型配置 */
export function getOpenAIModels(): OpenAIModelSet {
  return MODEL_PRESETS[getModelProvider()]
}

/** 当前生效的模型（模块加载时按环境变量解析，修改 .env 后需重启服务） */
export const OPENAI_MODELS = getOpenAIModels()

/** 对话/Agent 实际请求的模型 ID（可由 OPENAI_CHAT_MODEL 覆盖） */
export function getChatModelId(): string {
  return process.env.OPENAI_CHAT_MODEL?.trim() || OPENAI_MODELS.chat
}

/** 对用户展示的名称（可由 AGENT_MODEL_DISPLAY_NAME 覆盖，如 GPT-5.5） */
export function getModelDisplayName(): string {
  const explicit = process.env.AGENT_MODEL_DISPLAY_NAME?.trim()
  if (explicit) return explicit
  return getChatModelId()
}

export interface AgentModelMeta {
  chatModelId: string
  displayName: string
  provider: ModelProvider
  providerLabel: string
  apiMode: 'official' | 'compatible'
  baseURL?: string
}

export function getAgentModelMeta(): AgentModelMeta {
  const provider = getModelProvider()
  const baseURL = getAgentBaseURL()
  return {
    chatModelId: getChatModelId(),
    displayName: getModelDisplayName(),
    provider,
    providerLabel: provider === 'gpt' ? 'OpenAI GPT 系列' : '通义千问 Qwen 系列',
    apiMode: baseURL ? 'compatible' : 'official',
    baseURL,
  }
}

/** 写入 Agent 系统指令的模型身份说明 */
export function buildModelIdentityPrompt(): string {
  const meta = getAgentModelMeta()
  const lines = [
    `当前对话使用的 API 模型 ID：${meta.chatModelId}`,
    `向用户介绍时请使用的名称：${meta.displayName}`,
    `模型系列：${meta.providerLabel}`,
  ]
  if (meta.apiMode === 'compatible' && meta.baseURL) {
    lines.push(`接入方式：OpenAI 兼容 API（${meta.baseURL}），由网关按模型 ID 路由`)
  } else {
    lines.push('接入方式：OpenAI 官方 API')
  }
  return lines.join('\n')
}

/** 创建 OpenAI 客户端实例（默认 OPENAI_BASE_URL，可传入覆盖） */
export function createOpenAIClient(apiKey?: string, baseURLOverride?: string): OpenAI {
  const baseURL = baseURLOverride ?? getOpenAIBaseURL()
  return new OpenAI({
    apiKey: apiKey ?? getOpenAIApiKey(),
    ...(baseURL ? { baseURL } : {}),
  })
}

/** Agent / Chat 对话客户端（OPENAI_AGENT_BASE_URL 优先） */
export function createAgentOpenAIClient(apiKey?: string): OpenAI {
  return createOpenAIClient(apiKey ?? getAgentApiKey(), getAgentBaseURL())
}

/** 默认 OpenAI 客户端（OPENAI_BASE_URL，供 embedding 等） */
export const openaiClient = createOpenAIClient()

/** @deprecated 请优先使用 openaiClient，保留别名便于迁移 */
export const client = openaiClient

/**
 * 配置 @openai/agents（Agent / Multi-Agent）使用的客户端。
 * Qwen 系列走 Chat Completions；GPT 系列走 Responses API（Hosted Tools 依赖此模式）。
 */
export function configureOpenAIAgents(apiKey?: string): void {
  const key = apiKey ?? getAgentApiKey()
  const baseURL = getAgentBaseURL()

  setDefaultOpenAIKey(key)
  setDefaultOpenAIClient(createAgentOpenAIClient(key))

  // 仅直连官方 OpenAI 时使用 Responses API；配置了代理地址时一律走 Chat Completions
  if (isUsingGptModels() && !baseURL) {
    setOpenAIAPI('responses')
  } else {
    setOpenAIAPI('chat_completions')
  }

  if (baseURL) {
    setTracingDisabled(true)
  }
}
