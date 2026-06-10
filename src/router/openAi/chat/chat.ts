import type OpenAI from 'openai'
import {
  createAgentOpenAIClient,
  formatStreamErrorMessage,
  getAgentApiKey,
  getChatModelId,
  getOpenAIApiKey,
} from '../openai'
import { optimizeContext, type ChatMessage } from './context'
import { extractText, type UIMessage, type IncomingAttachment } from '../shared/uiMessage'
import { enqueueLine, startHeartbeat } from '../shared/stream'
import { generateImage, editImageFromDataUrl } from '../shared/openaiImages'
import { buildFilePayload, buildFolderZipPayload } from '../shared/exportFiles'

export type { UIMessage, IncomingAttachment }

// ── 系统提示 ──────────────────────────────────────────────────────────────────

const SYSTEM_PROMPT = `你是一个智能助手，支持以下能力：

1. **generate_image**：当用户要求「生成/创建/画/绘制」一张全新图片时使用。
   - 将用户的中文描述改写为高质量英文提示词再传入。
   - 不得用于标注或修改用户已上传的图片。

2. **edit_image**：当用户已上传图片，且要求对其进行标注、圈出、高亮、修改时使用。
   - 典型场景：「帮我圈出不同的地方」「在图上标出差异」「请把 X 位置标红」。
   - **多图场景**：用户可上传多张图片，并在文字中说明「第几张是什么」（如：第1张是 PS 参考图，第2张是原图）。按上传顺序编号为第1张、第2张……
   - 先根据用户描述理解各张图片的角色，对比参考图与待处理图，再对指定图片调用 edit_image。
   - imageIndex 指定要编辑的图片序号（从 1 开始）；参考图仅用于对比，不可作为编辑输入。
   - instruction 字段用英文写清楚要在目标图哪里做什么处理（具体位置、颜色、形状、风格）。
   - 需要用户已上传图片；如果没有上传图片，请告知用户先上传。

3. **export_file**：当用户要求「生成/导出/保存/下载」**单个**文件时使用。
   - 适用场景：生成报告、导出代码、保存 CSV/JSON、创建 Markdown 文档等。
   - filename 必须含完整扩展名，如 report.md、data.csv、script.py。
   - 支持常见文本格式：.md .txt .csv .json .html .ts .tsx .js .jsx .py .java .go .rs .sh .css .yaml .yml .sql 等。
   - content 为文件的完整文本内容，不要截断，确保内容完整。
   - 调用工具后，在回复中简短告知用户文件已生成并可下载。

4. **export_folder**：当用户要求导出**多个文件**或**整个项目/文件夹**时使用。
   - 适用场景：生成多文件项目、导出代码包、批量保存文档等。
   - folderName 为文件夹/压缩包名称（不含 .zip，系统自动追加），如 my-project、react-app。
   - files 为文件数组，每项含 path（文件夹内相对路径，如 src/index.ts）和 content（完整文本内容）。
   - 支持子目录结构：path 可含路径分隔符，如 src/utils/helper.ts。
   - 单文件请用 export_file；2 个及以上文件或明确要「文件夹/项目/压缩包」时用 export_folder。
   - 调用工具后，在回复中简短告知用户压缩包已生成并可下载。

工具选择原则：
- 有上传图片 + 要求标注/修改/按参考图处理某张图 → edit_image
- 多张图片时，根据用户文字说明判断各张角色，再对指定序号图片调用 edit_image
- 无上传图片 / 要求创建新图 → generate_image
- 要求生成/导出单个文件 → export_file
- 要求生成/导出多个文件或文件夹 → export_folder
- 纯文字分析（如找不同、描述图片）→ 直接回答，无需调用工具`

// ── 工具定义 ──────────────────────────────────────────────────────────────────

const GENERATE_IMAGE_TOOL: OpenAI.Chat.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'generate_image',
    description:
      '创建一张全新图片（不基于任何已上传图片）。仅在用户要求生成、创建、画、绘制全新图片时使用。' +
      '★ 不可用于标注或修改用户已上传的图片，那种情况请用 edit_image。',
    parameters: {
      type: 'object',
      required: ['prompt'],
      properties: {
        prompt: {
          type: 'string',
          description: '高质量英文图片提示词（80–150词，描述主体、风格、光线、构图）',
        },
        size: {
          type: 'string',
          enum: ['1024x1024', '1024x1536', '1536x1024'],
          description: '图片尺寸，默认 1024x1024',
        },
        quality: {
          type: 'string',
          enum: ['low', 'medium', 'high'],
          description: '图片质量，默认 medium',
        },
      },
    },
  },
}

const EDIT_IMAGE_TOOL: OpenAI.Chat.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'edit_image',
    description:
      '对用户已上传的指定图片进行标注、圈出、高亮或可视化修改。' +
      '典型场景：圈出差异、标记位置、添加箭头/文字说明；或按参考图效果处理待编辑图。' +
      '★ 多图时根据用户文字说明选择 imageIndex，参考图仅用于对比，不可作为编辑输入。' +
      '★ 只有用户已上传图片时才能调用此工具。',
    parameters: {
      type: 'object',
      required: ['instruction', 'imageIndex'],
      properties: {
        imageIndex: {
          type: 'integer',
          minimum: 1,
          description:
            '要编辑的图片序号（从 1 开始，按上传顺序）。根据用户在文字中说的「第几张」选择，如「第2张是原图请处理」则填 2。',
        },
        instruction: {
          type: 'string',
          description:
            '对图片编辑的详细英文指令。务必精确描述标注位置和方式，' +
            '例如：Draw a bright red circle around the rightmost beverage cup in the top image, ' +
            'which is absent or different in the bottom image.',
        },
        size: {
          type: 'string',
          enum: ['1024x1024', '1024x1536', '1536x1024'],
          description: '输出尺寸，默认 1024x1024',
        },
      },
    },
  },
}

const EXPORT_FILE_TOOL: OpenAI.Chat.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'export_file',
    description:
      '当用户要求生成、导出、保存或下载**单个**文件时使用。' +
      '支持 .md .txt .csv .json .html .ts .tsx .js .jsx .py .java .go .rs .sh .css .yaml .yml .sql 等常见文本格式。' +
      '多个文件或文件夹请用 export_folder。',
    parameters: {
      type: 'object',
      required: ['filename', 'content'],
      properties: {
        filename: {
          type: 'string',
          description:
            '文件名（含完整扩展名）。支持 .md .txt .csv .json .html .ts .tsx .js .jsx .py .java .go .rs .sh .css .yaml .yml .sql 等，如 report.md、data.csv、script.py',
        },
        content: {
          type: 'string',
          description: '文件的完整文本内容，不要截断，确保内容完整可直接保存使用',
        },
      },
    },
  },
}

const EXPORT_FOLDER_TOOL: OpenAI.Chat.ChatCompletionTool = {
  type: 'function',
  function: {
    name: 'export_folder',
    description:
      '当用户要求导出多个文件、整个项目或文件夹（压缩为 zip 下载）时使用。' +
      '适用于多文件代码项目、文档集合、配置文件包等。单文件请用 export_file。',
    parameters: {
      type: 'object',
      required: ['folderName', 'files'],
      properties: {
        folderName: {
          type: 'string',
          description: '文件夹/压缩包名称（不含 .zip），如 my-project、react-starter',
        },
        files: {
          type: 'array',
          description: '文件夹内的所有文件列表',
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: {
              path: {
                type: 'string',
                description:
                  '文件在文件夹内的相对路径，支持子目录，如 README.md、src/index.ts、src/utils/helper.ts',
              },
              content: {
                type: 'string',
                description: '该文件的完整文本内容，不要截断',
              },
            },
          },
        },
      },
    },
  },
}

// ── 多图附件辅助 ──────────────────────────────────────────────────────────────

function getImageAttachments(attachments: IncomingAttachment[]): IncomingAttachment[] {
  return attachments.filter((a) => a.type === 'image')
}

function getImageAttachmentByIndex(
  attachments: IncomingAttachment[],
  imageIndex: number
): IncomingAttachment | undefined {
  const images = getImageAttachments(attachments)
  const idx = Math.max(1, imageIndex) - 1
  return images[idx]
}

// ── 消息转换 ──────────────────────────────────────────────────────────────────

function toOpenAIMessages(
  rawMessages: UIMessage[],
  attachments: IncomingAttachment[] = []
): ChatMessage[] {
  const filtered = rawMessages.filter(
    (m) => m.role === 'user' || m.role === 'assistant' || m.role === 'system'
  )

  return filtered.map((m, idx) => {
    const text = extractText(m)
    const isLastUser = idx === filtered.length - 1 && m.role === 'user'

    if (isLastUser && attachments.length > 0) {
      const content: OpenAI.Chat.ChatCompletionContentPart[] = []
      if (text) content.push({ type: 'text', text })

      let imageIndex = 0
      for (const att of attachments) {
        if (att.type === 'image') {
          imageIndex += 1
          content.push({
            type: 'text',
            text: `\n[第${imageIndex}张图片：${att.name}]`,
          })
          content.push({ type: 'image_url', image_url: { url: att.data, detail: 'high' } })
        } else {
          content.push({
            type: 'text',
            text: `\n\n[附件: ${att.name}]\n\`\`\`\n${att.data}\n\`\`\``,
          })
        }
      }

      return { role: 'user', content }
    }

    return { role: m.role, content: text }
  })
}

// ── 主流函数 ──────────────────────────────────────────────────────────────────

export async function runChatStream(
  rawMessages: UIMessage[],
  apiKey: string,
  attachments: IncomingAttachment[] = []
): Promise<ReadableStream<Uint8Array>> {
  const chatClient = createAgentOpenAIClient(apiKey || getAgentApiKey())
  const imgApiKey = getOpenAIApiKey()
  const imageAttachments = getImageAttachments(attachments)
  const hasImageAttachment = imageAttachments.length > 0

  console.log(
    '[chat] runChatStream called, msgs:',
    rawMessages.length,
    'attachments:',
    attachments.length,
    'imageCount:',
    imageAttachments.length
  )

  const initialMessages = toOpenAIMessages(rawMessages, attachments)

  console.log('[chat] optimizeContext start, msgs:', initialMessages.length)
  let optimized: ChatMessage[]
  try {
    optimized = await optimizeContext(initialMessages, chatClient)
    console.log('[chat] optimizeContext done, optimized msgs:', optimized.length)
  } catch (err) {
    console.error('[chat] optimizeContext error:', err)
    throw err
  }

  // 有上传图片时，把 edit_image 工具加入可选列表
  const tools = hasImageAttachment
    ? [GENERATE_IMAGE_TOOL, EDIT_IMAGE_TOOL, EXPORT_FILE_TOOL, EXPORT_FOLDER_TOOL]
    : [GENERATE_IMAGE_TOOL, EXPORT_FILE_TOOL, EXPORT_FOLDER_TOOL]

  // 系统提示（注入工具选择规则）
  const systemMsg: ChatMessage = { role: 'system', content: SYSTEM_PROMPT }
  const messagesWithSystem: ChatMessage[] = [systemMsg, ...optimized]

  console.log(
    '[chat] stream created, tools:',
    tools.map((t) => ('function' in t ? t.function.name : '?'))
  )

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      // 心跳保活（图片生成/编辑耗时较长）
      const stopHeartbeat = startHeartbeat(controller)

      try {
        const currentMsgs: ChatMessage[] = [...messagesWithSystem]

        // Agent 循环
        let loopCount = 0
        let continueLoop = true
        while (continueLoop) {
          loopCount++
          console.log(`[chat] loop #${loopCount} start, msgs: ${currentMsgs.length}`)

          let stream
          try {
            stream = await chatClient.chat.completions.create({
              model: getChatModelId(),
              messages: currentMsgs,
              stream: true,
              tools,
              tool_choice: 'auto',
            })
            console.log(`[chat] loop #${loopCount} stream created`)
          } catch (err) {
            console.error(`[chat] loop #${loopCount} chat.completions.create error:`, err)
            throw err
          }

          let assistantText = ''
          let finishReason = ''
          const toolCallMap = new Map<number, { id: string; name: string; arguments: string }>()

          for await (const chunk of stream) {
            const delta = chunk.choices[0]?.delta
            const reason = chunk.choices[0]?.finish_reason ?? ''
            if (reason) finishReason = reason

            if (delta?.content) {
              assistantText += delta.content
              enqueueLine(controller, { type: 'text', delta: delta.content })
            }

            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const i = tc.index
                if (!toolCallMap.has(i)) toolCallMap.set(i, { id: '', name: '', arguments: '' })
                const entry = toolCallMap.get(i)!
                if (tc.id) entry.id = tc.id
                if (tc.function?.name) entry.name += tc.function.name
                if (tc.function?.arguments) entry.arguments += tc.function.arguments
              }
            }
          }

          console.log(
            `[chat] loop #${loopCount} stream ended, finishReason: ${finishReason},`,
            'toolCalls:',
            toolCallMap.size,
            'textLen:',
            assistantText.length
          )

          if (finishReason === 'tool_calls' && toolCallMap.size > 0) {
            const toolCalls = Array.from(toolCallMap.values()).map((tc) => ({
              type: 'function' as const,
              id: tc.id,
              function: { name: tc.name, arguments: tc.arguments },
            }))
            currentMsgs.push({
              role: 'assistant',
              content: assistantText || null,
              tool_calls: toolCalls,
            } as ChatMessage)

            for (const tc of toolCalls) {
              console.log(
                `[chat] tool call: ${tc.function.name}, args: ${tc.function.arguments.slice(0, 120)}`
              )

              // ── generate_image ─────────────────────────────────────────────
              if (tc.function.name === 'generate_image') {
                try {
                  const args = JSON.parse(tc.function.arguments) as {
                    prompt: string
                    size?: string
                    quality?: string
                  }
                  console.log('[chat] generate_image start, prompt:', args.prompt.slice(0, 80))
                  const result = await generateImage({
                    apiKey: imgApiKey,
                    prompt: args.prompt,
                    size: args.size,
                    quality: args.quality,
                  })
                  console.log(
                    '[chat] generate_image done, hasB64:',
                    !!result.b64,
                    'hasUrl:',
                    !!result.url
                  )
                  enqueueLine(controller, {
                    type: 'image_result',
                    data: { ...result, size: args.size ?? '1024x1024' },
                  })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: true }),
                  } as ChatMessage)
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err)
                  console.error('[chat] generate_image error:', err)
                  enqueueLine(controller, { type: 'text', delta: `\n\n❌ 图片生成失败: ${msg}` })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: false, error: msg }),
                  } as ChatMessage)
                }

                // ── export_file ────────────────────────────────────────────────
              } else if (tc.function.name === 'export_file') {
                try {
                  const args = JSON.parse(tc.function.arguments) as {
                    filename: string
                    content: string
                  }
                  console.log('[chat] export_file:', args.filename, 'len:', args.content.length)
                  const payload = buildFilePayload(args.filename, args.content)
                  enqueueLine(controller, { type: 'file_result', data: payload })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: true, filename: args.filename, size: payload.size }),
                  } as ChatMessage)
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err)
                  console.error('[chat] export_file error:', err)
                  enqueueLine(controller, { type: 'text', delta: `\n\n❌ 文件导出失败: ${msg}` })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: false, error: msg }),
                  } as ChatMessage)
                }

                // ── export_folder ──────────────────────────────────────────────
              } else if (tc.function.name === 'export_folder') {
                try {
                  const args = JSON.parse(tc.function.arguments) as {
                    folderName: string
                    files: { path: string; content: string }[]
                  }
                  console.log('[chat] export_folder:', args.folderName, 'files:', args.files.length)
                  const payload = await buildFolderZipPayload(args.folderName, args.files)
                  enqueueLine(controller, { type: 'file_result', data: payload })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({
                      success: true,
                      filename: payload.filename,
                      fileCount: payload.fileCount,
                      size: payload.size,
                    }),
                  } as ChatMessage)
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err)
                  console.error('[chat] export_folder error:', err)
                  enqueueLine(controller, { type: 'text', delta: `\n\n❌ 文件夹导出失败: ${msg}` })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: false, error: msg }),
                  } as ChatMessage)
                }

                // ── edit_image ─────────────────────────────────────────────────
              } else if (tc.function.name === 'edit_image') {
                const args = JSON.parse(tc.function.arguments) as {
                  instruction: string
                  imageIndex?: number
                  size?: string
                }
                const imageIndex = args.imageIndex ?? 1
                const imgAtt = getImageAttachmentByIndex(attachments, imageIndex)
                if (!imgAtt) {
                  console.warn('[chat] edit_image called but image not found at index:', imageIndex)
                  enqueueLine(controller, {
                    type: 'text',
                    delta: `\n\n⚠️ 未找到第 ${imageIndex} 张图片，请检查上传数量或在描述中说明正确的图片序号`,
                  })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: false, error: `image index ${imageIndex} not found` }),
                  } as ChatMessage)
                  continue
                }
                try {
                  console.log(
                    '[chat] edit_image start, instruction:',
                    args.instruction.slice(0, 80),
                    'imageIndex:',
                    imageIndex,
                    'name:',
                    imgAtt.name,
                    'mimeType:',
                    imgAtt.mimeType,
                    'dataLen:',
                    imgAtt.data.length
                  )
                  const result = await editImageFromDataUrl({
                    apiKey: imgApiKey,
                    instruction: args.instruction,
                    imageDataUrl: imgAtt.data,
                    mimeType: imgAtt.mimeType ?? 'image/png',
                    size: args.size,
                  })
                  console.log(
                    '[chat] edit_image done, hasB64:',
                    !!result.b64,
                    'hasUrl:',
                    !!result.url
                  )
                  enqueueLine(controller, {
                    type: 'image_result',
                    data: { ...result, size: args.size ?? '1024x1024' },
                  })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: true }),
                  } as ChatMessage)
                } catch (err) {
                  const msg = err instanceof Error ? err.message : String(err)
                  console.error('[chat] edit_image error:', err)
                  enqueueLine(controller, { type: 'text', delta: `\n\n❌ 图片标注失败: ${msg}` })
                  currentMsgs.push({
                    role: 'tool',
                    tool_call_id: tc.id,
                    content: JSON.stringify({ success: false, error: msg }),
                  } as ChatMessage)
                }
              }
            }
          } else {
            continueLoop = false
          }
        }
        console.log('[chat] agent loop finished')
      } catch (err) {
        const raw = err instanceof Error ? err.message : String(err)
        console.error('[chat] stream error:', err)
        enqueueLine(controller, {
          type: 'text',
          delta: `\n\n❌ 错误: ${formatStreamErrorMessage(raw)}`,
        })
      } finally {
        stopHeartbeat()
        controller.close()
        console.log('[chat] stream closed')
      }
    },
  })
}
