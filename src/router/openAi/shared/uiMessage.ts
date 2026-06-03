// ── 公共 UIMessage 类型与工具函数 ─────────────────────────────────────────────
// 所有需要前端消息转换的模块都应从此处导入，避免重复定义

export interface UIMessage {
  role: 'user' | 'assistant' | 'system'
  parts: { type: string; text?: string }[]
}

/** 前端传来的附件（图片用 base64 data URL，文本文件用原始文本内容） */
export interface IncomingAttachment {
  type: 'image' | 'file'
  data: string
  name: string
  mimeType?: string
}

/** 从 UIMessage 的 parts 中提取纯文本内容 */
export function extractText(msg: UIMessage): string {
  return msg.parts
    .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
    .map((p) => p.text)
    .join('')
}
