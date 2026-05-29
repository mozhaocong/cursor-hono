import { v4 as uuidv4 } from 'uuid'
import { qdrantClient } from '../../qdrant/client'
import { createEmbeddings } from '../embedding/embedding'
import { OPENAI_MODELS } from '../openai'

export const EMBEDDING_MODEL = OPENAI_MODELS.embedding
export const DEFAULT_VECTOR_SIZE = 1536

export interface KnowledgeItem {
  id?: string
  text: string
  metadata?: Record<string, unknown>
}

export interface SearchResult {
  id: string | number
  score: number
  text: string
  metadata: Record<string, unknown>
}

/** 确保 collection 存在，不存在则自动创建（1536 维 Cosine） */
export async function ensureCollection(collectionName: string, vectorSize = DEFAULT_VECTOR_SIZE) {
  try {
    await qdrantClient.getCollection(collectionName)
  } catch {
    await qdrantClient.createCollection(collectionName, {
      vectors: { size: vectorSize, distance: 'Cosine' },
    })
  }
}

/** 批量嵌入文本并写入 Qdrant */
export async function addToKnowledgeBase(
  collectionName: string,
  items: KnowledgeItem[],
): Promise<{ count: number; usage: { total_tokens: number } }> {
  await ensureCollection(collectionName)

  const texts = items.map((it) => it.text)
  const embResult = await createEmbeddings(texts)

  const points = embResult.embeddings.map((emb, i) => ({
    id: items[i].id ?? uuidv4(),
    vector: emb.embedding,
    payload: {
      text: items[i].text,
      ...(items[i].metadata ?? {}),
      _createdAt: new Date().toISOString(),
    },
  }))

  await qdrantClient.upsert(collectionName, { points, wait: true })

  return {
    count: points.length,
    usage: embResult.usage,
  }
}

/** 语义搜索：将查询文本嵌入后在 Qdrant 中检索最相近的条目 */
export async function searchKnowledgeBase(
  collectionName: string,
  query: string,
  limit = 5,
  scoreThreshold?: number,
): Promise<SearchResult[]> {
  const embResult = await createEmbeddings([query])
  const vector = embResult.embeddings[0].embedding

  const results = await qdrantClient.search(collectionName, {
    vector,
    limit,
    score_threshold: scoreThreshold,
    with_payload: true,
    with_vector: false,
  })

  return results.map((r) => ({
    id: r.id,
    score: r.score,
    text: (r.payload?.text as string) ?? '',
    metadata: Object.fromEntries(
      Object.entries(r.payload ?? {}).filter(([k]) => k !== 'text'),
    ),
  }))
}

/** 从知识库删除指定 ID 的条目 */
export async function deleteFromKnowledgeBase(
  collectionName: string,
  ids: Array<string | number>,
) {
  await qdrantClient.delete(collectionName, { points: ids, wait: true })
  return { deleted: ids.length }
}
