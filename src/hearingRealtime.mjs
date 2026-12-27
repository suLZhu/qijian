// OpenAI Realtime Transcription client: stream PCM16 24kHz audio while the
// user speaks, commit on VAD end, receive the final transcript. Main chat
// model is untouched. Only for api.openai.com hearing vendors; other
// providers keep the file-upload path.
import { orderedKeys } from './vendors.mjs'

export function realtimeTranscriptionConfig(vendor, config) {
  let host = ''
  try { host = new URL(vendor?.endpoint || '').hostname } catch {}
  const model = String(config?.model || '').trim()
  if (host !== 'api.openai.com' || !/transcribe/i.test(model)) return null
  const key = orderedKeys(vendor.keys).find(k => k.value)?.value
  if (!key) return null
  return {
    url: 'wss://api.openai.com/v1/realtime?intent=transcription',
    key, model, vendorId: vendor.id, vendorName: vendor.name || vendor.id,
    endpoint: vendor.endpoint || '',
    language: typeof config?.language === 'string' && /^[a-z]{2}$/i.test(config.language.trim())
      ? config.language.trim().toLowerCase() : '',
  }
}

export function pcm16Base64(float32, inputRate, outputRate = 24000) {
  const ratio = inputRate / outputRate
  const length = Math.floor(float32.length / ratio)
  const bytes = new Uint8Array(length * 2)
  const view = new DataView(bytes.buffer)
  for (let i = 0; i < length; i++) {
    const sample = Math.max(-1, Math.min(1, float32[Math.floor(i * ratio)] || 0))
    view.setInt16(i * 2, Math.round(sample * 32767), true)
  }
  let raw = ''
  for (let i = 0; i < bytes.length; i += 8192) raw += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(raw)
}

// Returns { sendAudio(base64), commit(): Promise<string>, close() } or null
// when WebSocket is unavailable. Failures reject commit so callers can fall
// back to file transcription with the recorded audio.
export function openRealtimeTranscription({ url, key, model, language }, WebSocketImpl = globalThis.WebSocket) {
  if (typeof WebSocketImpl !== 'function') return null
  let ws
  try { ws = new WebSocketImpl(url, ['realtime', 'openai-insecure-api-key.' + key]) } catch { return null }
  let ready = false, failed = null, finalText = '', deltaText = '', usage = null
  const queued = []
  let settle
  const done = new Promise((resolve, reject) => { settle = { resolve, reject } })
  done.catch(() => {})
  const fail = error => { if (!failed) { failed = error; settle.reject(error) } }
  ws.onopen = () => {
    ws.send(JSON.stringify({
      type: 'transcription_session.update',
      session: {
        input_audio_format: 'pcm16',
        input_audio_transcription: { model, ...(language ? { language } : {}) },
        turn_detection: null,
      },
    }))
    ready = true
    for (const chunk of queued.splice(0)) ws.send(chunk)
  }
  ws.onmessage = event => {
    let data
    try { data = JSON.parse(event.data) } catch { return }
    if (data.type === 'conversation.item.input_audio_transcription.delta' && typeof data.delta === 'string') deltaText += data.delta
    else if (data.type === 'conversation.item.input_audio_transcription.completed') {
      if (data.usage && typeof data.usage === 'object') usage = data.usage
      finalText = typeof data.transcript === 'string' ? data.transcript : deltaText
      settle.resolve(finalText.trim())
    } else if (data.type === 'error') fail(new Error(data.error?.message || '实时识别失败'))
  }
  ws.onerror = () => fail(new Error('实时识别连接失败'))
  ws.onclose = () => { if (!finalText) fail(new Error('实时识别连接已关闭')) }
  return {
    get usage() { return usage },
    sendAudio(base64) {
      if (failed || !base64) return
      const message = JSON.stringify({ type: 'input_audio_buffer.append', audio: base64 })
      if (ready && ws.readyState === 1) ws.send(message)
      else queued.push(message)
    },
    async commit(timeoutMs = 8000) {
      if (failed) throw failed
      const sendCommit = () => ws.send(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      if (ready && ws.readyState === 1) sendCommit()
      else queued.push(JSON.stringify({ type: 'input_audio_buffer.commit' }))
      return Promise.race([
        done,
        new Promise((_, reject) => setTimeout(() => reject(new Error('实时识别超时')), timeoutMs)),
      ])
    },
    close() { try { ws.close() } catch {} },
  }
}
