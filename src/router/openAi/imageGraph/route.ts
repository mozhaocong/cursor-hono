import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runImageGraphStream } from './imageGraph'
import { ndjsonStreamResponse } from '../shared/stream'

const app = new Hono()

app.post('/openAi/image-graph', async (c) => {
  const { messages, size = '1024x1024', quality = 'medium' } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runImageGraphStream(messages, apiKey, { size, quality })
  return ndjsonStreamResponse(stream)
})

export default app
