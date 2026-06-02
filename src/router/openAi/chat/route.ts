import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runChatStream } from './chat'

const app = new Hono()

app.post('/openAi/chat', async (c) => {
  let body: { messages?: unknown; attachments?: unknown }
  try {
    body = await c.req.json()
  } catch (err) {
    console.error('[chat route] JSON parse error:', err)
    return c.json({ error: 'invalid JSON' }, 400)
  }
  const { messages = [], attachments = [] } = body
  console.log('[chat route] POST /openAi/chat, msgs:', (messages as unknown[]).length,
    'attachments:', (attachments as unknown[]).length)
  const apiKey = getOpenAIApiKey()

  let stream: ReadableStream<Uint8Array>
  try {
    stream = await runChatStream(
      messages as Parameters<typeof runChatStream>[0],
      apiKey,
      attachments as Parameters<typeof runChatStream>[2]
    )
  } catch (err) {
    console.error('[chat route] runChatStream error:', err)
    return c.json({ error: String(err) }, 500)
  }

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
})

export default app
