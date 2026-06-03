import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runMultiAgentStream } from './multiAgent'
import { ndjsonStreamResponse } from '../shared/stream'

const app = new Hono()

app.post('/openAi/multi-agent', async (c) => {
  const { messages } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runMultiAgentStream(messages, apiKey)
  return ndjsonStreamResponse(stream)
})

export default app
