import { Hono } from 'hono'
import { cosineSimilarity, createEmbeddings } from './embedding'

const app = new Hono()

app.post('/openAi/embedding', async (c) => {
  const { texts, dimensions } = await c.req.json<{
    texts: string[]
    dimensions?: number
  }>()

  if (!Array.isArray(texts) || texts.length === 0) {
    return c.json({ error: '请提供至少一段文本' }, 400)
  }

  if (texts.some((t) => typeof t !== 'string' || !t.trim())) {
    return c.json({ error: '文本不能为空' }, 400)
  }

  if (texts.length > 20) {
    return c.json({ error: '最多支持 20 段文本' }, 400)
  }

  const result = await createEmbeddings(texts, dimensions)

  const similarityMatrix: number[][] = []
  for (let i = 0; i < result.embeddings.length; i++) {
    similarityMatrix[i] = []
    for (let j = 0; j < result.embeddings.length; j++) {
      similarityMatrix[i][j] = cosineSimilarity(
        result.embeddings[i].embedding,
        result.embeddings[j].embedding,
      )
    }
  }

  return c.json({
    ...result,
    similarityMatrix,
  })
})

export default app
