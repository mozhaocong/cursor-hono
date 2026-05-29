import { Hono } from 'hono'
import { getOpenAIApiKey } from '../openai'
import { runChatStream } from './chat'

const app = new Hono()

app.post('/openAi/chat', async (c) => {
  const { messages } = await c.req.json()
  const apiKey = getOpenAIApiKey()

  const stream = await runChatStream(messages, apiKey)

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Transfer-Encoding': 'chunked',
      'Cache-Control': 'no-cache',
    },
  })
})

export default app
