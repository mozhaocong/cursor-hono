import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runImageGraphStream } from './imageGraph'

const app = new Hono()

app.post('/openAi/image-graph', async (c) => {
  const { messages, size = '1024x1024', quality = 'medium' } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runImageGraphStream(messages, apiKey, { size, quality })

  return new Response(stream, {
    headers: {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
})

export default app
