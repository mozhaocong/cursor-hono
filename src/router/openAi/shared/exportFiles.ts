import JSZip from 'jszip'

import type { FileResultPayload } from './protocol'

const EXT_MIME: Record<string, string> = {
  md: 'text/markdown',
  txt: 'text/plain',
  csv: 'text/csv',
  json: 'application/json',
  html: 'text/html',
  xml: 'application/xml',
  ts: 'text/typescript',
  tsx: 'text/typescript',
  js: 'text/javascript',
  jsx: 'text/javascript',
  py: 'text/x-python',
  java: 'text/x-java',
  go: 'text/x-go',
  rs: 'text/x-rust',
  sh: 'text/x-sh',
  css: 'text/css',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  toml: 'text/toml',
  sql: 'text/x-sql',
}

export function inferMimeType(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? ''
  return EXT_MIME[ext] ?? 'text/plain'
}

export function buildFilePayload(filename: string, content: string): FileResultPayload {
  const size = new TextEncoder().encode(content).length
  return {
    filename,
    content,
    mimeType: inferMimeType(filename),
    size,
    encoding: 'text',
  }
}

export interface FolderFileEntry {
  /** 文件夹内相对路径，如 src/index.ts、README.md */
  path: string
  content: string
}

function normalizeZipPath(path: string): string {
  return path.replace(/^\/+/, '').replace(/\\/g, '/').trim()
}

export async function buildFolderZipPayload(
  folderName: string,
  files: FolderFileEntry[],
): Promise<FileResultPayload> {
  if (files.length === 0) throw new Error('files 不能为空')

  const zip = new JSZip()
  const entries: string[] = []

  for (const file of files) {
    const path = normalizeZipPath(file.path)
    if (!path) throw new Error('文件路径不能为空')
    if (entries.includes(path)) throw new Error(`重复的文件路径: ${path}`)
    zip.file(path, file.content)
    entries.push(path)
  }

  const zipBytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  const base64 = Buffer.from(zipBytes).toString('base64')
  const filename = folderName.endsWith('.zip') ? folderName : `${folderName}.zip`

  return {
    filename,
    content: base64,
    mimeType: 'application/zip',
    size: zipBytes.length,
    encoding: 'base64',
    fileCount: files.length,
    entries,
  }
}
