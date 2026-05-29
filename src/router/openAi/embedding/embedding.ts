import { client, OPENAI_MODELS } from '../openai'

export interface EmbeddingItem {
  index: number
  text: string
  embedding: number[]
}

export interface EmbeddingResult {
  model: string
  dimensions: number
  embeddings: EmbeddingItem[]
  usage: {
    prompt_tokens: number
    total_tokens: number
  }
}

export async function createEmbeddings(
  texts: string[],
  dimensions?: number
): Promise<EmbeddingResult> {
  const model = OPENAI_MODELS.embedding
  const params: Parameters<typeof client.embeddings.create>[0] = {
    model,
    input: texts,
    encoding_format: 'float',
  }
  if (dimensions) {
    params.dimensions = dimensions
  }

  const response = await client.embeddings.create(params)

  const embeddings: EmbeddingItem[] = response.data.map((item, i) => ({
    index: item.index,
    text: texts[i],
    embedding: item.embedding,
  }))

  return {
    model: response.model,
    dimensions: embeddings[0]?.embedding.length ?? 0,
    embeddings,
    usage: {
      prompt_tokens: response.usage.prompt_tokens,
      total_tokens: response.usage.total_tokens,
    },
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0
  let normA = 0
  let normB = 0
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i]
    normA += a[i] * a[i]
    normB += b[i] * b[i]
  }
  if (normA === 0 || normB === 0) return 0
  return dot / (Math.sqrt(normA) * Math.sqrt(normB))
}
