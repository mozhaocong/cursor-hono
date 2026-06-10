import { randomUUID } from 'crypto'

interface StoredFile {
  buffer: Buffer
  mimeType: string
  fileName: string
  expiresAt: number
}

const store = new Map<string, StoredFile>()
const TTL_MS = 60 * 60 * 1000

function mimeFromName(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase()
  switch (ext) {
    case 'png':
      return 'image/png'
    case 'webp':
      return 'image/webp'
    case 'gif':
      return 'image/gif'
    default:
      return 'image/jpeg'
  }
}

function parseImageData(data: string, mimeType?: string, fileName?: string): {
  buffer: Buffer
  mimeType: string
} {
  if (data.startsWith('data:')) {
    const match = data.match(/^data:([^;]+);base64,(.+)$/s)
    if (!match) throw new Error('无效的图片 data URL')
    return {
      mimeType: mimeType || match[1],
      buffer: Buffer.from(match[2], 'base64'),
    }
  }
  return {
    mimeType: mimeType || mimeFromName(fileName || 'image.jpg'),
    buffer: Buffer.from(data, 'base64'),
  }
}

export function saveUploadedFile(params: {
  data: string
  name: string
  mimeType?: string
}): { file_id: string; mime_type: string; file_name: string } {
  const { buffer, mimeType } = parseImageData(params.data, params.mimeType, params.name)
  const file_id = randomUUID()
  store.set(file_id, {
    buffer,
    mimeType,
    fileName: params.name,
    expiresAt: Date.now() + TTL_MS,
  })
  return { file_id, mime_type: mimeType, file_name: params.name }
}

export function getStoredFile(fileId: string): StoredFile | undefined {
  const file = store.get(fileId)
  if (!file) return undefined
  if (Date.now() > file.expiresAt) {
    store.delete(fileId)
    return undefined
  }
  return file
}
