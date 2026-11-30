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
