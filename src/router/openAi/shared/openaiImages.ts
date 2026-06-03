// ── OpenAI 图片 API 公共封装 ──────────────────────────────────────────────────
// chat 和 imageGraph 共用 gpt-image-2 的生成与编辑能力

import { createOpenAIClient } from '../openai'

export type ImageSize = '1024x1024' | '1024x1536' | '1536x1024'
export type ImageQuality = 'low' | 'medium' | 'high'

export interface ImageResult {
  b64?: string
  url?: string
}

export interface GenerateImageOptions {
  apiKey: string
  prompt: string
  size?: string
  quality?: string
}

export interface EditImageOptions {
  apiKey: string
  instruction: string
  imageDataUrl: string
  mimeType?: string
  size?: string
}

/**
 * 调用 gpt-image-2 生成全新图片
 */
export async function generateImage(options: GenerateImageOptions): Promise<ImageResult> {
  const { apiKey, prompt, size = '1024x1024', quality = 'medium' } = options
  const openai = createOpenAIClient(apiKey)
  const response = await openai.images.generate({
    model: 'gpt-image-2',
    prompt,
    n: 1,
    size: size as ImageSize,
    quality: quality as ImageQuality,
  })
  return {
    b64: (response.data[0] as { b64_json?: string })?.b64_json,
    url: response.data[0]?.url,
  }
}

/**
 * 调用 gpt-image-2 编辑已有图片（用于在原图上标注、圈出差异等场景）
 * @param options.imageDataUrl base64 data URL 格式的原始图片
 */
export async function editImageFromDataUrl(options: EditImageOptions): Promise<ImageResult> {
  const { apiKey, instruction, imageDataUrl, mimeType = 'image/png', size = '1024x1024' } = options
  const openai = createOpenAIClient(apiKey)

  const base64Data = imageDataUrl.replace(/^data:[^;]+;base64,/, '')
  const buffer = Buffer.from(base64Data, 'base64')
  const file = new File([buffer], 'upload.png', { type: mimeType })

  const response = (await openai.images.edit({
    model: 'gpt-image-2',
    image: file,
    prompt: instruction,
    n: 1,
    size: size as ImageSize,
  } as Parameters<typeof openai.images.edit>[0])) as { data: { b64_json?: string; url?: string }[] }

  return {
    b64: response.data[0]?.b64_json,
    url: response.data[0]?.url,
  }
}
