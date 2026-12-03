import { modelListUrl, orderedKeys } from './vendors.mjs'
import { directModelFetch } from './nativeSystem.mjs'

export const SPEECH_SETTINGS_KEY = 'ai-home.media.audio'
export const ELEVENLABS_KEY = 'ai-home.speech.elevenlabs-key'
export const ELEVENLABS_MODELS = ['eleven_flash_v2_5','eleven_multilingual_v2']
export const DEFAULT_ELEVENLABS_MODEL = ELEVENLABS_MODELS[0]
const ELEVENLABS_BASE = 'https://api.elevenlabs.io/v1/text-to-speech/'
const trimmed = value => typeof value === 'string' ? value.trim() : ''

export function speechVoiceScope(settings) {
  return settings?.provider==='elevenlabs'?'elevenlabs':'compatible:'+trimmed(settings?.vendor)
}

function normalizeVoicePresets(raw) {
  const presets=[]
  for(const item of Array.isArray(raw)?raw:[]){
    const scope=trimmed(item?.scope),voiceId=trimmed(item?.voiceId).slice(0,256),name=trimmed(item?.name).slice(0,48)
    if(!scope||!voiceId||!name||presets.some(p=>p.scope===scope&&p.voiceId===voiceId))continue
    presets.push({scope,voiceId,name})
    if(presets.length>=80)break
  }
  return presets
}

export function availableSpeechVoices(settings) {
  const scope=speechVoiceScope(settings)
  const current=trimmed(settings?.provider==='elevenlabs'?settings?.elevenLabs?.voiceId:settings?.voice)
  const voices=normalizeVoicePresets(settings?.voicePresets).filter(p=>p.scope===scope)
  if(current&&!voices.some(p=>p.voiceId===current))voices.unshift({scope,voiceId:current,name:'全局已保存音色'})
  return voices
}

function normalizeSpeechSettings(value) {
  const config = value && typeof value === 'object' ? value : {}
  const official = config.elevenLabs && typeof config.elevenLabs === 'object' ? config.elevenLabs : {}
  return {
    provider:config.provider==='elevenlabs' ? 'elevenlabs' : 'compatible',
    vendor:trimmed(config.vendor),
    model:trimmed(config.model),
    voice:trimmed(config.voice) || 'alloy',
    path:trimmed(config.path) || 'audio/speech',
    ...(Array.isArray(config.voicePresets)?{voicePresets:normalizeVoicePresets(config.voicePresets)}:{}),
    elevenLabs:{
      voiceId:trimmed(official.voiceId),
      model:ELEVENLABS_MODELS.includes(official.model) ? official.model : DEFAULT_ELEVENLABS_MODEL,
    },
  }
}

export function readSpeechSettings(storage = globalThis.localStorage) {
  try { return normalizeSpeechSettings(JSON.parse(storage.getItem(SPEECH_SETTINGS_KEY) || 'null')) }
  catch { return normalizeSpeechSettings(null) }
}

export function readElevenLabsKey(storage = globalThis.localStorage) {
  try { return trimmed(storage.getItem(ELEVENLABS_KEY)) }
  catch { return '' }
}

export function saveSpeechSettings(settings, {elevenLabsApiKey,storage=globalThis.localStorage} = {}) {
  const normalized = normalizeSpeechSettings(settings)
  const previous = storage.getItem(SPEECH_SETTINGS_KEY)
  storage.setItem(SPEECH_SETTINGS_KEY,JSON.stringify(normalized))
  try {
    if (elevenLabsApiKey !== undefined) {
      const key=trimmed(elevenLabsApiKey)
      if(key) storage.setItem(ELEVENLABS_KEY,key)
      else storage.removeItem(ELEVENLABS_KEY)
    }
  } catch (error) {
    try {
      if (previous===null) storage.removeItem(SPEECH_SETTINGS_KEY)
      else storage.setItem(SPEECH_SETTINGS_KEY,previous)
    } catch { /* Report the original storage failure. */ }
    throw error
  }
  return normalized
}

const emojiAndOrnaments = /(?:[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200D\uFE0E\uFE0F]|[\u{E0020}-\u{E007F}]|[☆★♡♥♬♪♫♩◆◇■□▪▫✧✦])/gu

// Remove stage directions from speech without changing the original chat text.
export function cleanSpeechText(text) {
  const withoutActions = String(text ?? '').replace(emojiAndOrnaments,'').replace(/(?<![*＊])([*＊])[^*＊\n]+\1(?![*＊])/gu,' ')
  let depth=0, spoken=''
  for(const char of withoutActions) {
    if(char==='('||char==='（') { if(!depth)spoken+=' ';depth++;continue }
    if(char===')'||char==='）') { if(depth)depth--;continue }
    if(!depth)spoken+=char
  }
  return spoken
    .replace(/[*＊]+/gu,'')
    .replace(/\s+/gu,' ')
    .replace(/\s+([，。！？、：；…,.!?;:])/gu,'$1')
    .trim()
}

function requireSpokenText(value) {
  const text=cleanSpeechText(value)
  if(!/[\p{L}\p{N}]/u.test(text)) throw new Error('没有可朗读的内容。括号动作、表情和装饰不会读出。')
  return text
}

async function postCompatibleSpeech({vendor,config,text,signal,fetchImpl}) {
  if (!vendor || !trimmed(config?.model)) throw new Error('请选择语音供应商并填写模型')
  const base = new URL('./', modelListUrl({ ...vendor, modelsPath: '' }))
  const url = new URL(config.path || 'audio/speech', base)
  if (!['http:', 'https:'].includes(base.protocol) || url.origin !== base.origin || url.username || url.password) throw new Error('接口路径必须属于所选供应商')
  const key = orderedKeys(vendor.keys).find(item => item.value)?.value
  if (!key) throw new Error('请先在供应商设置中保存 API Key')
  const response = await fetchImpl(url.href, {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model:config.model.trim(), input:text, voice:config.voice || 'alloy' }), signal,
  })
  if (!response.ok) throw new Error('供应商返回 HTTP ' + response.status)
  const audio = await response.blob()
  if (!audio.size) throw new Error('语音接口没有返回音频')
  return audio
}

/** Legacy OpenAI-compatible path, retained for existing configurations. */
export async function synthesizeSpeech({vendor,config,text,signal,fetchImpl=directModelFetch}) {
  signal?.throwIfAborted()
  return postCompatibleSpeech({vendor,config,text:requireSpokenText(text),signal,fetchImpl})
}

/** One runtime and settings transport; provider credentials never cross origins. */
export async function synthesizeConfiguredSpeech({vendors=[],text:rawText,voiceId,signal,fetchImpl=directModelFetch,
  settings,elevenLabsApiKey,storage=globalThis.localStorage}) {
  signal?.throwIfAborted()
  const text = requireSpokenText(rawText)
  const config = settings===undefined ? readSpeechSettings(storage) : normalizeSpeechSettings(settings)
  const voiceOverride = trimmed(voiceId)
  if(config.provider==='elevenlabs') {
    const key=elevenLabsApiKey===undefined ? readElevenLabsKey(storage) : trimmed(elevenLabsApiKey)
    if(!key || /[\r\n]/u.test(key)) throw new Error('请填写有效的 ElevenLabs API Key')
    const selectedVoice=voiceOverride || config.elevenLabs.voiceId
    if(!/^[A-Za-z0-9_-]{1,128}$/u.test(selectedVoice)) throw new Error('请填写 ElevenLabs 的 Voice ID，不要粘贴网址')
    const model=config.elevenLabs.model
    const response=await fetchImpl(ELEVENLABS_BASE+encodeURIComponent(selectedVoice),{
      method:'POST',redirect:'error',signal,
      headers:{'xi-api-key':key,'Content-Type':'application/json',Accept:'audio/mpeg'},
      body:JSON.stringify({text,model_id:model}),
    })
    if(!response.ok) throw new Error('ElevenLabs 返回 HTTP '+response.status)
    const decoded=await response.blob()
    if(!decoded.size) throw new Error('ElevenLabs 未返回音频')
    const audio=await generatedVoiceFile(decoded)
    signal?.throwIfAborted()
    return {audio,text,model,vendorId:'elevenlabs',vendor:'ElevenLabs'}
  }
  const vendor=vendors.find(v=>v?.id===config.vendor&&v.enabled!==false&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  const audio=await postCompatibleSpeech({vendor,config:{...config,voice:voiceOverride||config.voice},text,signal,fetchImpl})
  signal?.throwIfAborted()
  return {audio,text,model:config.model,vendorId:vendor.id,vendor:vendor.name||vendor.id}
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
