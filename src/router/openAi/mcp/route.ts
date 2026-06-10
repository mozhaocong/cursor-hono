import type { Context } from 'hono'
import { Hono } from 'hono'
import type { IncomingAttachment } from '../shared/uiMessage'
import { buildImageFileRef, hasImageInput, mergeAttachmentsIntoArgs } from './attachments'
import { getStoredFile } from './files'
import { callMcpTool, getMcpStatus, listMcpTools } from './mcp'

const app = new Hono()

function getPublicBaseUrl(c: Context): string {
  const configured = process.env.HONO_PUBLIC_BASE_URL?.trim()
  if (configured) return configured.replace(/\/$/, '')

  const host = c.req.header('host') || '127.0.0.1:3015'
  const proto = c.req.header('x-forwarded-proto') || 'http'
  return `${proto}://${host}`
}

app.get('/openAi/mcp/status', async (c) => {
  const status = await getMcpStatus()
  return c.json(status, status.connected ? 200 : 503)
})

app.get('/openAi/mcp/tools', async (c) => {
  try {
    const tools = await listMcpTools()
    return c.json({ tools })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return c.json({ error: message }, 503)
  }
})

app.get('/openAi/mcp/files/:fileId', (c) => {
  const file = getStoredFile(c.req.param('fileId'))
  if (!file) return c.json({ error: '文件不存在或已过期' }, 404)

  return new Response(new Uint8Array(file.buffer), {
    headers: {
      'Content-Type': file.mimeType,
      'Content-Disposition': `inline; filename="${encodeURIComponent(file.fileName)}"`,
      'Cache-Control': 'private, max-age=3600',
    },
  })
})

app.post('/openAi/mcp/upload', async (c) => {
  const body = await c.req.json<{
    type?: string
    data?: string
    name?: string
    mimeType?: string
  }>()

  if (body.type !== 'image' || !body.data?.trim() || !body.name?.trim()) {
    return c.json({ error: '请上传图片附件（type=image, data, name）' }, 400)
  }

  try {
    const attachment: IncomingAttachment = {
      type: 'image',
      data: body.data,
      name: body.name,
      mimeType: body.mimeType,
    }
    const fileRef = buildImageFileRef(attachment, getPublicBaseUrl(c))
    return c.json(fileRef)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return c.json({ error: message }, 400)
  }
})

app.post('/openAi/mcp/call', async (c) => {
  const body = await c.req.json<{
    name?: string
    arguments?: Record<string, unknown>
    attachments?: IncomingAttachment[]
  }>()
  const { name, arguments: args = {}, attachments = [] } = body

  if (!name || typeof name !== 'string') {
    return c.json({ error: '请提供工具名称 name' }, 400)
  }

  const mergedArgs = mergeAttachmentsIntoArgs(
    name,
    args,
    Array.isArray(attachments) ? attachments : [],
    getPublicBaseUrl(c)
  )

  if (name === 'image_to_yolo' && !hasImageInput(mergedArgs)) {
    return c.json({ error: '请提供 image 附件、image_url 或 image_path' }, 400)
  }

  try {
    const outcome = await callMcpTool(name, mergedArgs)
    if (!outcome.ok) {
      return c.json(
        {
          error: outcome.error,
          isError: true,
          ...outcome.result,
        },
        502
      )
    }
    return c.json(outcome.result)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    console.error(`[mcp] call "${name}" threw:`, message)
    return c.json({ error: message, isError: true }, 500)
  }
})

export default app
