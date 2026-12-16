import {friendlyHttpError,readHttpErrorDetail} from './chatHttpError.mjs'
import { modelListUrl, orderedKeys, providerProtocolOf } from './vendors.mjs'
import { directModelFetch } from './nativeSystem.mjs'

export const DEFAULT_HEARING_PATH = 'audio/transcriptions'
export const HEARING_PROMPT_MAX = 240
const hearingCatalog = {
  whisper: { id:'whisper-1', label:'Whisper' },
  standard:[{ id:'gpt-4o-mini-transcribe', label:'GPT-4o Mini 转写' }, { id:'gpt-4o-transcribe', label:'GPT-4o 转写' }],
  openai:{ id:'gpt-transcribe', label:'GPT Transcribe' },
}
const officialHearingPresets = new Map([
  ['api.groq.com',[{id:'whisper-large-v3-turbo',label:'Groq Whisper Large v3 Turbo'},{id:'whisper-large-v3',label:'Groq Whisper Large v3'}]],
  ['api.mistral.ai',[{id:'voxtral-mini-transcribe-3',label:'Mistral Voxtral Mini Transcribe 3'},{id:'voxtral-small-transcribe-3',label:'Mistral Voxtral Small Transcribe 3'}]],
  // 硅基流动听觉走它自己的模型名，路径仍是 OpenAI 兼容的 audio/transcriptions。
  ['api.siliconflow.cn',[{id:'FunAudioLLM/SenseVoiceSmall',label:'硅基流动 SenseVoiceSmall'},{id:'TeleAI/TeleSpeechASR',label:'硅基流动 TeleSpeechASR'}]],
  ['api.siliconflow.com',[{id:'FunAudioLLM/SenseVoiceSmall',label:'硅基流动 SenseVoiceSmall'},{id:'TeleAI/TeleSpeechASR',label:'硅基流动 TeleSpeechASR'}]],
])

// Provider-aware hearing defaults: GPT 走 GPT 路径、硅基流动走硅基流动路径。
export function hearingProviderDefaults(vendor) {
  let host = ''
  try { host = new URL(vendor?.endpoint || '').hostname } catch {}
  if (host === 'api.openai.com') return { provider: 'openai', path: DEFAULT_HEARING_PATH, model: 'gpt-4o-mini-transcribe', realtime: true }
  if (host === 'api.siliconflow.cn' || host === 'api.siliconflow.com') return { provider: 'siliconflow', path: DEFAULT_HEARING_PATH, model: 'FunAudioLLM/SenseVoiceSmall', realtime: false }
  if (officialHearingPresets.has(host)) return { provider: host, path: DEFAULT_HEARING_PATH, model: officialHearingPresets.get(host)[0].id, realtime: false }
  return { provider: 'compatible', path: DEFAULT_HEARING_PATH, model: '', realtime: false }
}
const speechRecognitionId = /whisper|transcribe|transcript|speech[-_ ]?to[-_ ]?text|(?:^|[/_-])(?:asr|stt|paraformer|sensevoice|fireredasr|funasr|seamlessm4t)(?:$|[/_.-])/i

export function hearingModelPresets(vendor) {
  if (!vendor) return []
  const listed = (vendor.models || []).filter(model => !model.hidden && speechRecognitionId.test(model.id)).map(model => ({value:model.id,label:model.name || model.id}))
  const protocol = providerProtocolOf(vendor)
  const compatible = protocol !== 'anthropic' && protocol !== 'gemini'
  let host = ''
  try { host = new URL(vendor.endpoint).hostname } catch {}
  const common = compatible ? (officialHearingPresets.get(host) || [...(host==='api.openai.com' ? [hearingCatalog.openai] : []), hearingCatalog.whisper, ...hearingCatalog.standard]) : []
  return [...new Map([...common.map(({id,label})=>({value:id,label})),...listed].map(option=>[option.value,option])).values()]
}

export function hearingUrl(vendor,path) {
  let base, url
  try {
    base = new URL('./',modelListUrl({ ...vendor,modelsPath:'' }))
    // Endpoint may be pasted as .../v1/chat/completions or without /v1;
    // normalize so GPT and 硅基流动 both land on /v1/audio/transcriptions.
    base.pathname = base.pathname.replace(/\/chat\/completions\/?$/i,'/')
    if (['api.openai.com','api.siliconflow.cn','api.siliconflow.com','api.groq.com'].includes(base.hostname)
      && !/\/v1\/?$/.test(base.pathname)) base.pathname = base.pathname.replace(/\/?$/,'/v1/')
    const clean = String(path || '').trim().replace(/^\/+/, '').replace(/^v1\//i,'')
    url = new URL(clean,base)
  } catch { throw new Error('识别供应商地址或接口路径无效') }
  if (!['http:','https:'].includes(base.protocol) || url.origin !== base.origin || url.username || url.password) throw new Error('接口路径必须属于所选供应商')
  return url
}

export function validateHearingConfig(vendor,config) {
  if (!vendor || !String(config?.model || '').trim()) throw new Error('请选择识别供应商并填写模型')
  if (!String(config?.path || '').trim()) throw new Error('请填写识别接口路径')
  hearingUrl(vendor,config.path)
}

export async function recognizeAudio({ vendor, config, file, signal, onAttempt, fetchImpl = directModelFetch }) {
  validateHearingConfig(vendor,config)
  signal?.throwIfAborted()
  if (!file || !file.size || file.size > 25 * 1024 * 1024) throw new Error('请选择不超过25 MB的非空音频')
  const url = hearingUrl(vendor,config.path)
  const key = orderedKeys(vendor.keys).find(k => k.value)?.value
  if (!key) throw new Error('请先配置识别供应商的 API Key')
  let options
  if (config.mode === 'understand') {
    const ext = file.name.split('.').pop()?.toLowerCase()
    if (ext !== 'wav' && ext !== 'mp3') throw new Error('此音频理解协议仅支持 WAV 或 MP3，请上传对应格式')
    const bytes = new Uint8Array(await file.arrayBuffer())
    let raw = ''
    for (let i=0;i<bytes.length;i+=8192) raw += String.fromCharCode(...bytes.subarray(i,i+8192))
    options = { method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify({model:config.model,messages:[{role:'user',content:[{type:'text',text:'请客观描述音频中的语音、环境声音及可辨识事件。不确定的内容请注明，不要猜测。'},{type:'input_audio',input_audio:{data:btoa(raw),format:ext}}]}],modalities:['text'],stream:false}),signal }
  } else if (config.mode === 'transcribe') {
    const form = new FormData()
    const model = String(config.model).trim()
    const language = typeof config.language === 'string' ? config.language.trim().toLowerCase() : ''
    const prompt = typeof config.prompt === 'string' ? config.prompt.trim().slice(0,HEARING_PROMPT_MAX) : ''
    form.append('model',model)
    // GPT Transcribe accepts a language array, unlike older OpenAI-compatible transcription endpoints.
    if (/^[a-z]{2}$/.test(language)) form.append(model === 'gpt-transcribe' ? 'languages[]' : 'language',language)
    if (prompt && url.hostname==='api.mistral.ai' && /^voxtral-(?:mini|small)-transcribe-3$/u.test(model)) {
      for (const term of prompt.split(/[,，、\n]+/u).map(term=>term.trim()).filter(Boolean).slice(0,20)) form.append('context_bias',term)
    } else if (prompt) form.append('prompt',prompt)
    form.append('file',file,'audio.'+(file.name.split('.').pop()?.replace(/[^a-z0-9]/gi,'')||'wav'))
    const request = new Request(url,{method:'POST',body:form})
    options = { method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':request.headers.get('Content-Type')},body:await request.arrayBuffer(),signal }
  } else throw new Error('不支持的听觉模式')
  signal?.throwIfAborted()
  const timeoutMs = 120000
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  const timer = setTimeout(()=>controller.abort(new DOMException('识别请求超时，请重试','TimeoutError')),timeoutMs)
  signal?.addEventListener('abort',cancel,{once:true})
  try {
    onAttempt?.()
    const response = await fetchImpl(url.href,{...options,signal:controller.signal,timeoutMs})
    controller.signal.throwIfAborted()
    if (!response.ok) {
      const status = response.status
      const detail = await readHttpErrorDetail(response)
      throw Object.assign(new Error(friendlyHttpError(status,detail,{label:'识别接口',includeHint:false})),{status})
    }
    let data
    try { data = await response.json() } catch {
      controller.signal.throwIfAborted()
      throw new Error('识别接口返回了无效数据')
    }
    controller.signal.throwIfAborted()
    const text = config.mode === 'understand' ? data?.choices?.[0]?.message?.content : data?.text
    if (typeof text !== 'string' || !text.trim()) throw Object.assign(new Error('接口未返回识别文字'),{code:'HEARING_EMPTY_TRANSCRIPT'})
    return { text, usage:data?.usage || null, status:response.status }
  } catch(error) {
    controller.signal.throwIfAborted()
    if(error instanceof TypeError) throw new Error('无法连接识别接口，请检查网络或供应商地址')
    throw error
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort',cancel)
  }
}
