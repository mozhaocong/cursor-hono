import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runLangGraphStream } from './langGraph'
import { ndjsonStreamResponse } from '../shared/stream'

const app = new Hono()

app.post('/openAi/lang-graph', async (c) => {
  const { messages } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runLangGraphStream(messages, apiKey)
  return ndjsonStreamResponse(stream)
})

export default app
