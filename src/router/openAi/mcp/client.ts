import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { getOpenAIApiKey, getOpenAIBaseURL } from '../openai'

const DEFAULT_MCP_SERVER_URL = 'http://127.0.0.1:3020/mcp'
const DEFAULT_MCP_SERVER_PATH = '/Users/mozhaocong/自己项目/openAI-mcp'

type McpConnectionMode = 'http' | 'stdio'

let client: Client | null = null
let connectPromise: Promise<Client> | null = null

function getMcpServerUrl(): string {
  return process.env.OPENAI_MCP_SERVER_URL?.trim() || DEFAULT_MCP_SERVER_URL
}

function getMcpServerPath(): string {
  return process.env.OPENAI_MCP_SERVER_PATH?.trim() || DEFAULT_MCP_SERVER_PATH
}

function getConnectionMode(): McpConnectionMode {
  const url = process.env.OPENAI_MCP_SERVER_URL?.trim()
  if (url === 'stdio' || url === 'local') return 'stdio'
  if (url) return 'http'
  return 'http'
}

function buildServerEnv(): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) env[key] = value
  }
  const apiKey = getOpenAIApiKey()
  const baseURL = getOpenAIBaseURL()
  if (apiKey) env.OPENAI_API_KEY = apiKey
  if (baseURL) env.OPENAI_BASE_URL = baseURL
  return env
}

async function connectHttpClient(): Promise<Client> {
  const url = getMcpServerUrl()
  const transport = new StreamableHTTPClientTransport(new URL(url))
  const mcpClient = new Client({ name: 'hono-mcp-client', version: '1.0.0' })
  await mcpClient.connect(transport)
  return mcpClient
}

async function connectStdioClient(): Promise<Client> {
  const serverPath = getMcpServerPath()
  const transport = new StdioClientTransport({
    command: 'node',
    args: ['src/server.js'],
    cwd: serverPath,
    env: buildServerEnv(),
    stderr: 'pipe',
  })
  const mcpClient = new Client({ name: 'hono-mcp-client', version: '1.0.0' })
  await mcpClient.connect(transport)
  return mcpClient
}

export async function getMcpClient(): Promise<Client> {
  if (client) return client
  if (connectPromise) return connectPromise

  const mode = getConnectionMode()
  connectPromise = (mode === 'http' ? connectHttpClient() : connectStdioClient()).then(
    (mcpClient) => {
      client = mcpClient
      return mcpClient
    }
  )

  try {
    return await connectPromise
  } catch (err) {
    connectPromise = null
    throw err
  }
}

export function getMcpServerInfo() {
  const mode = getConnectionMode()
  if (mode === 'http') {
    return { mode, url: getMcpServerUrl() }
  }
  return {
    mode,
    path: getMcpServerPath(),
    command: 'node src/server.js',
  }
}
