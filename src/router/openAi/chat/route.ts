import { Hono } from 'hono'
import { streamText, convertToModelMessages } from 'ai'
import { openai } from '@ai-sdk/openai'
import { optimizeContext } from './context'

const app = new Hono()

app.post('/openAi/chat', async (c) => {
  const { messages } = await c.req.json()

  const modelMessages = await convertToModelMessages(messages)
  const optimized = await optimizeContext(modelMessages)

  const result = streamText({
    model: openai('gpt-5.4-mini'),
    messages: optimized,
  })

  return result.toTextStreamResponse()
})

export default app
