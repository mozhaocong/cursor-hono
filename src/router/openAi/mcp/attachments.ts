import type { IncomingAttachment } from '../shared/uiMessage'
import { saveUploadedFile } from './files'

export interface McpImageFileRef {
  download_url: string
  file_id: string
  mime_type?: string
  file_name?: string
}

const TOOL_FILE_PARAMS: Record<string, string[]> = {
  image_to_yolo: ['image'],
}

export function buildImageFileRef(
  attachment: IncomingAttachment,
  publicBaseUrl: string
): McpImageFileRef {
  const saved = saveUploadedFile({
    data: attachment.data,
    name: attachment.name,
    mimeType: attachment.mimeType,
  })
  const base = publicBaseUrl.replace(/\/$/, '')
  return {
    file_id: saved.file_id,
    download_url: `${base}/openAi/mcp/files/${saved.file_id}`,
    mime_type: saved.mime_type,
    file_name: saved.file_name,
  }
}

export function mergeAttachmentsIntoArgs(
  toolName: string,
  args: Record<string, unknown>,
  attachments: IncomingAttachment[],
  publicBaseUrl: string
): Record<string, unknown> {
  const merged = { ...args }
  const fileParams = TOOL_FILE_PARAMS[toolName] ?? []

  for (const param of fileParams) {
    if (merged[param] !== undefined && merged[param] !== null) continue
    if (param !== 'image') continue

    const imageAtt = attachments.find((a) => a.type === 'image')
    if (imageAtt) {
      merged.image = buildImageFileRef(imageAtt, publicBaseUrl)
    }
  }

  return merged
}

export function hasImageInput(args: Record<string, unknown>): boolean {
  const image = args.image
  if (typeof image === 'string' && image.trim()) return true
  if (image && typeof image === 'object') return true
  if (typeof args.image_url === 'string' && args.image_url.trim()) return true
  if (typeof args.image_path === 'string' && args.image_path.trim()) return true
  return false
}
