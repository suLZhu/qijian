import { apiFetch } from './apiBase.mjs'
import { extractDocumentText, MAX_DOCUMENT_BYTES } from './documentText'

export async function readChatAttachment(file: File, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (file.size > MAX_DOCUMENT_BYTES) throw new Error('单个文件不能超过 12 MB')
  const metadata = { name: file.name, type: file.type.split(';')[0] || 'application/octet-stream', size: file.size }
  if (!file.type.startsWith('image/') && !file.type.startsWith('audio/')) {
    return { ...metadata, textContent: (await extractDocumentText(file)).text }
  }
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('附件读取失败'))
    reader.readAsDataURL(file)
  })
  signal?.throwIfAborted()
  try {
    const response = await apiFetch('/api/attachments', {
      method: 'POST', credentials: 'include', signal, headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: file.name, mime: metadata.type, data: dataUrl.slice(dataUrl.indexOf(',') + 1) }),
    })
    if (response.ok) {
      const saved = await response.json()
      if (saved.id && saved.url) return { ...metadata, dataUrl, preview: String(saved.url), assetId: String(saved.id) }
    }
  } catch { /* Images can remain in the current draft. */ }
  signal?.throwIfAborted()
  if (file.type.startsWith('audio/')) throw new Error('语音保存失败，请重试')
  return { ...metadata, dataUrl, preview: URL.createObjectURL(file) }
}
