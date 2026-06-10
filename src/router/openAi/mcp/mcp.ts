import { getMcpClient, getMcpServerInfo } from './client'
import { extractMcpToolErrorText, type McpToolCallRawResult } from './errors'

export async function getMcpStatus() {
  try {
    const mcpClient = await getMcpClient()
    await mcpClient.ping()
    const version = mcpClient.getServerVersion()
    return {
      connected: true,
      server: getMcpServerInfo(),
      version: version ?? null,
      capabilities: mcpClient.getServerCapabilities() ?? null,
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return {
      connected: false,
      server: getMcpServerInfo(),
      error: message,
    }
  }
}

export async function listMcpTools() {
  const mcpClient = await getMcpClient()
  const result = await mcpClient.listTools()
  return result.tools
}

export interface McpToolCallOutcome {
  ok: boolean
  result: McpToolCallRawResult
  error?: string
}

export async function callMcpTool(
  name: string,
  args: Record<string, unknown>
): Promise<McpToolCallOutcome> {
  const mcpClient = await getMcpClient()
  const result = (await mcpClient.callTool({
    name,
    arguments: args,
  })) as McpToolCallRawResult

  const error = extractMcpToolErrorText(result)
  if (error) {
    console.error(`[mcp] tool "${name}" failed:`, error)
    return { ok: false, result, error }
  }

  return { ok: true, result }
}
