// Build OpenAI-compatible vision parts from stored message attachments.
// Keep binary image data out of persisted conversations; rehydrate only while sending.
const imageMime = value => /^image\/(png|jpeg|jpg|webp|gif)$/i.test(String(value || ''))
const dataImage = value => /^data:image\/(png|jpeg|jpg|webp|gif);base64,/i.test(String(value || ''))
const MAX_IMAGE_BYTES = 12 * 1024 * 1024

export function stableAttachmentReference(a) {
  if (a?.assetId) return '/api/attachments/' + encodeURIComponent(String(a.assetId))
  const p = String(a?.preview || '')
  if (p.startsWith('/api/attachments/') || dataImage(p) || /^https:\/\//i.test(p)) return p
  return ''
}

export function dataUrlFromBlob(blob, signal) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    const cleanup = () => signal?.removeEventListener('abort',abort)
    const abort = () => { cleanup(); reader.abort(); reject(signal.reason) }
    reader.onerror = () => { cleanup(); reject(new Error('图片编码失败')) }
    reader.onload = () => { cleanup(); resolve(String(reader.result || '')) }
    if(signal?.aborted){ reject(signal.reason); return }
    signal?.addEventListener('abort',abort,{once:true})
    try{reader.readAsDataURL(blob)}catch(error){cleanup();reject(error)}
  })
}

// A vision endpoint may not support animated GIF data; extract a static frame for
// model input, while the actual chat attachment remains animated for the user.
export function gifFirstFrame(dataUrl) {
  if (!/^data:image\/gif;base64,/i.test(dataUrl) || typeof document === 'undefined') return Promise.resolve(dataUrl)
  return new Promise(resolve => {
    const image = new Image()
    image.onload = () => {
      try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, 1536 / Math.max(image.naturalWidth, image.naturalHeight, 1))
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/png'))
      } catch { resolve(dataUrl) }
    }
    image.onerror = () => resolve(dataUrl)
    image.src = dataUrl
  })
}

export async function visionPartForAttachment(attachment, fetchAttachment) {
  const a = attachment || {}
  if (!imageMime(a.type)) return { part: null, problem: /^image\//i.test(String(a.type||'')) ? '图片格式不受支持：'+String(a.name||'未命名图片') : '' }
  let url = String(a.dataUrl || '')
  if (!dataImage(url)) {
    const ref = stableAttachmentReference(a)
    if (!ref) return { part: null, problem: '图片原始数据已丢失：' + String(a.name || '未命名图片') }
    if (dataImage(ref)) url = ref
    else {
      try {
        const response = await fetchAttachment(ref)
        if (!response.ok) throw new Error('HTTP ' + response.status)
        const blob = await response.blob()
        if (blob.size > MAX_IMAGE_BYTES) throw new Error('图片超过 12 MB')
        if (!imageMime(blob.type || a.type)) throw new Error('附件不是可用图片')
        url = await dataUrlFromBlob(blob)
      } catch {
        return { part: null, problem: '无法读取图片内容：' + String(a.name || '未命名图片') }
      }
    }
  }
  if (!dataImage(url)) return { part: null, problem: '图片格式不受支持：' + String(a.name || '未命名图片') }
  url = await gifFirstFrame(url.replace(/^data:image\/jpg;/i,'data:image/jpeg;'))
  return { part: { type: 'image_url', image_url: { url } }, problem: '' }
}

export async function messageWithVision(role, text, attachments, fetchAttachment) {
  const parts = [{ type: 'text', text: String(text || '') }]
  const problems = []
  for (const a of attachments || []) {
    const { part, problem } = await visionPartForAttachment(a, fetchAttachment)
    if (part) parts.push(part)
    if (problem) problems.push(problem)
  }
  if (problems.length) parts[0].text += '\n[附件读取状态：' + problems.join('；') + '。请勿猜测缺失的图片内容]'
  return {
    role,
    content: parts.length > 1 ? (parts[0].text.trim()?parts:parts.slice(1)) : parts[0].text.trimStart(),
  }
}


// Historical image payloads are expensive and were previously outside the text
// compaction budget. Keep only the newest N user messages with images when
// rebuilding history; the current user message is handled separately and is
// never affected by this helper.
export function historyVisionMessageIndexes(messages, maxMessages = 1) {
  const list = Array.isArray(messages) ? messages : []
  const limit = Math.max(0, Number(maxMessages) || 0)
  if (!limit) return new Set()
  const indexes = []
  for (let i = list.length - 1; i >= 0 && indexes.length < limit; i--) {
    const message = list[i]
    if (message?.role !== 'user' || !Array.isArray(message?.attachments)) continue
    if (message.attachments.some(a => /^image\//i.test(String(a?.type||'')))) indexes.push(i)
  }
  return new Set(indexes)
}

export function historicalMessageWithoutVision(message) {
  if (!message || message.role !== 'user' || !Array.isArray(message.attachments) || !message.attachments.length) {
    return { role: message?.role, content: message?.content }
  }
  const names = message.attachments.filter(a => imageMime(a?.type)).map(a => String(a?.name || '图片')).slice(0, 6)
  const suffix = names.length ? '\n[较早图片未重复发送：' + names.join('、') + '；需要重新看图时请让用户重发或引用最近图片。]' : ''
  return { role: message.role, content: String(message.content || '') + suffix }
}

// Historical replay is bounded independently of today's attachments. Reuse
// prepared images only within their original assistant/chat/backend, in RAM.
export const HISTORY_VISION_TIMEOUT_MS = 3500
const HISTORY_IMAGE_LIMIT = 3 * 1024 * 1024 // encoded characters
const HISTORY_COMPRESS_THRESHOLD = 500 * 1024
export function createHistoryVisionCache({ maxEntries = 8, maxBytes = 8 * 1024 * 1024, ttlMs = 5 * 60_000, now = Date.now } = {}) {
  const entries = new Map()
  let bytes = 0
  const remove = key => { bytes -= entries.get(key)?.length || 0; entries.delete(key) }
  return {
    get(key) {
      const entry = entries.get(key)
      if (!entry) return ''
      if (entry.expires <= now()) { remove(key); return '' }
      entries.delete(key)
      entries.set(key,entry)
      return entry.url
    },
    set(key,url) {
      if (!key || !dataImage(url) || url.length > maxBytes || maxEntries < 1) return
      remove(key)
      entries.set(key,{url,length:url.length,expires:now()+ttlMs})
      bytes += url.length
      while(entries.size>maxEntries||bytes>maxBytes)remove(entries.keys().next().value)
    },
  }
}

function compactHistoryImage(url, signal) {
  const gif = /^data:image\/gif;base64,/i.test(url)
  if ((!gif && url.length <= HISTORY_COMPRESS_THRESHOLD) || typeof document === 'undefined') return Promise.resolve(url)
  return new Promise((resolve,reject)=>{
    const image = new Image()
    const done = fn => {
      image.onload = image.onerror = null
      signal.removeEventListener('abort',cancel)
      fn()
    }
    const cancel = () => done(()=>{image.src='';reject(signal.reason)})
    if(signal.aborted){cancel();return}
    signal.addEventListener('abort',cancel,{once:true})
    image.onerror = () => done(()=>reject(new Error('历史图片解码失败')))
    image.onload = () => done(()=>{
      try {
        const scale=Math.min(1,1536/Math.max(1,image.naturalWidth,image.naturalHeight))
        const canvas=document.createElement('canvas')
        canvas.width=Math.max(1,Math.round(image.naturalWidth*scale))
        canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
        const context=canvas.getContext('2d')
        // Prefer WebP for the historical copy: alpha survives, and the PNG
        // fallback keeps transparency on older WebViews.
        context.drawImage(image,0,0,canvas.width,canvas.height)
        const smaller=canvas.toDataURL('image/webp',0.86)
        resolve(dataImage(smaller)&&(gif||smaller.length<url.length)?smaller:url)
      } catch { resolve(url) }
    })
    image.src=url
  })
}

async function getHistoryImage(a, { cache, scope, fetchAttachment, signal, readThumbnail }) {
  // Embedded preview is the only existing compressed/thumbnail format on a
  // message. Stable asset URLs still hold the original; never fetch an
  // external thumbnail alongside a good local source.
  const inline=[a.thumbnail,a.preview,a.dataUrl].find(dataImage)
  const ref=stableAttachmentReference(a)
  // Asset IDs are immutable. Inline-only stickers are already encoded and
  // inexpensive; don't make their entire URL part of a long-lived cache key.
  const key=ref&&!dataImage(ref)&&!inline?JSON.stringify([scope,ref,a.type]):''
  const cached=key?cache?.get(key):''
  if(cached)return cached
  let url=inline
  if (!url&&ref&&readThumbnail) {
    const thumbnail=await readThumbnail(scope,ref).catch(()=>'')
    signal.throwIfAborted()
    // Do not copy this entry into the RAM cache: its absolute disk expiry still applies.
    if(dataImage(thumbnail)&&thumbnail.length<=HISTORY_IMAGE_LIMIT)return thumbnail
  }
  if (!url) {
    if (!ref) throw Error('missing')
    const response=await fetchAttachment(ref,signal)
    if(!response.ok)throw Error('missing')
    const length=Number(response.headers?.get('Content-Length'))
    if(length>MAX_IMAGE_BYTES)throw Error('unavailable')
    const blob=await response.blob()
    signal.throwIfAborted()
    if(!blob.size||blob.size>MAX_IMAGE_BYTES||!imageMime(blob.type||a.type))throw Error('unavailable')
    url=await dataUrlFromBlob(blob,signal)
  }
  if(!dataImage(url))throw Error('unavailable')
  const prepared=await compactHistoryImage(url.replace(/^data:image\/jpg;/i,'data:image/jpeg;'),signal)
  signal.throwIfAborted()
  if(!dataImage(prepared)||prepared.length>HISTORY_IMAGE_LIMIT)throw Error('unavailable')
  if(key)cache?.set(key,prepared)
  return prepared
}

const historicalFailureText={timeout:'历史图片读取超时',unavailable:'历史图片文件不可用'}

/** Rebuild only the chosen previous turn, with one deadline for both images. */
export async function historicalMessageWithVision(message, {fetchAttachment, signal, scope = '', cache, readThumbnail, timeoutMs = HISTORY_VISION_TIMEOUT_MS} = {}) {
  signal?.throwIfAborted()
  const attachments=(message.attachments||[]).filter(a=>/^image\//i.test(String(a?.type||''))).slice(-2)
  const io=new AbortController()
  const abort=()=>io.abort(signal?.reason)
  signal?.addEventListener('abort',abort,{once:true})
  let stop
  const interrupted=new Promise(resolve=>{
    stop=()=>resolve(null)
    io.signal.addEventListener('abort',stop,{once:true})
  })
  const timer=setTimeout(()=>io.abort(new DOMException('历史图片读取超时','TimeoutError')),timeoutMs)
  try {
    const outcomes=await Promise.all(attachments.map(async a=>{
      const read=getHistoryImage(a,{fetchAttachment,signal:io.signal,scope,cache,readThumbnail}).catch(()=>null)
      const url=await Promise.race([read,interrupted])
      if(url)return {part:{type:'image_url',image_url:{url}}}
      return {failure:io.signal.reason?.name==='TimeoutError'?'timeout':'unavailable'}
    }))
    signal?.throwIfAborted()
    const parts=outcomes.flatMap(row=>row.part?[row.part]:[])
    const failures=[...new Set(outcomes.flatMap(row=>row.failure?[row.failure]:[]))]
    const notice=failures.length?failures.map(reason=>historicalFailureText[reason]).join('、')+(parts.length?'，已跳过无法读取的图片':'，已切换纯文本发送'):''
    const text=[
      String(message.content||''),
      ...failures.map(reason=>'[历史图片读取状态：'+historicalFailureText[reason]+'，当前无法查看该图片，请明确告知用户，不要猜测图片内容]'),
    ].filter(Boolean).join('\n')
    return {
      message:{role:message.role,content:parts.length?(text.trim()?[{type:'text',text},...parts]:parts):text},
      notice,
    }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',abort)
    io.signal.removeEventListener('abort',stop)
  }
}
