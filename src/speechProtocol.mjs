import { modelListUrl, orderedKeys } from './vendors.mjs'
import { directModelFetch } from './nativeSystem.mjs'

/** Generate speech with the saved provider configuration; no UI or playback state. */
export async function synthesizeSpeech({ vendor, config, text, signal, fetchImpl = directModelFetch }) {
  if (!vendor || !String(config?.model || '').trim() || !String(text || '').trim()) throw new Error('请选择供应商并填写模型和内容')
  const base = new URL('./', modelListUrl({ ...vendor, modelsPath: '' }))
  const url = new URL(config.path || 'audio/speech', base)
  if (!['http:', 'https:'].includes(base.protocol) || url.origin !== base.origin || url.username || url.password) throw new Error('接口路径必须属于所选供应商')
  const key = orderedKeys(vendor.keys).find(item => item.value)?.value
  if (!key) throw new Error('请先在供应商设置中保存 API Key')
  const response = await fetchImpl(url.href, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: String(config.model).trim(), input: text, voice: config.voice || 'alloy' }), signal,
  })
  if (!response.ok) throw new Error('供应商返回 HTTP ' + response.status)
  const audio = await response.blob()
  if (!audio.size) throw new Error('语音接口没有返回音频')
  return audio
}

const voiceFormats = new Map([
  ['audio/mpeg', ['audio/mpeg', 'mp3']],
  ['audio/mp3', ['audio/mpeg', 'mp3']],
  ['audio/wav', ['audio/wav', 'wav']],
  ['audio/wave', ['audio/wav', 'wav']],
  ['audio/x-wav', ['audio/wav', 'wav']],
  ['audio/ogg', ['audio/ogg', 'ogg']],
  ['audio/opus', ['audio/ogg', 'opus']],
  ['audio/webm', ['audio/webm', 'webm']],
  ['audio/flac', ['audio/flac', 'flac']],
  ['audio/x-flac', ['audio/flac', 'flac']],
  ['audio/aac', ['audio/aac', 'aac']],
  ['audio/mp4', ['audio/mp4', 'm4a']],
  ['audio/x-m4a', ['audio/mp4', 'm4a']],
])

/** Preserve the audio MIME for attachment persistence, including gateways that omit the MIME. */
export async function generatedVoiceFile(audio) {
  const type = audio.type.split(';')[0].trim().toLowerCase()
  let format = voiceFormats.get(type)
  if (!format && (!type || type === 'application/octet-stream' || type === 'binary/octet-stream')) {
    const bytes = new Uint8Array(await audio.slice(0, 12).arrayBuffer())
    const head = String.fromCharCode(...bytes)
    if (head.startsWith('RIFF') && head.slice(8) === 'WAVE') format = voiceFormats.get('audio/wav')
    else if (head.startsWith('OggS')) format = voiceFormats.get('audio/ogg')
    else if (head.startsWith('fLaC')) format = voiceFormats.get('audio/flac')
    else if (head.slice(4, 8) === 'ftyp') format = voiceFormats.get('audio/mp4')
    else if (bytes[0] === 0xff && (bytes[1] & 0xf6) === 0xf0) format = voiceFormats.get('audio/aac')
    else if (head.startsWith('ID3') || (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)) format = voiceFormats.get('audio/mpeg')
    else if (head.startsWith('\x1a\x45\xdf\xa3')) format = voiceFormats.get('audio/webm')
  }
  if (!format || !audio.size) throw new Error('语音接口未返回支持播放的音频格式')
  const [mime, extension] = format
  return new File([audio], '助手语音.' + extension, { type: mime })
}
