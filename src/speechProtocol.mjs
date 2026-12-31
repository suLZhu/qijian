import {friendlyHttpError,readHttpErrorDetail} from './chatHttpError.mjs'
import { modelListUrl, orderedKeys, providerProtocolOf, isRetryableKeyStatus, vendorAllowsFunction } from './vendors.mjs'
import { specForModel } from './modelSpecs.mjs'
import { directModelFetch } from './nativeSystem.mjs'
import { readAssistantVoiceId,writeAssistantVoiceId } from './assistantVoice.mjs'
import { runWithPipelineTimeout } from './chatSendState.mjs'
import {centralSet,centralRemove,centralAssertNoLeftover} from './centralWriteGate.mjs'

export const SPEECH_SETTINGS_KEY = 'ai-home.media.audio'
export const ELEVENLABS_KEY = 'ai-home.speech.elevenlabs-key'
export const ELEVENLABS_MODELS = ['eleven_flash_v2_5','eleven_multilingual_v2','eleven_v3','eleven_v4']
export const DEFAULT_ELEVENLABS_MODEL = ELEVENLABS_MODELS[0]
export function elevenLabsSupportsSpeed(model) {
  return model==='eleven_flash_v2_5'||model==='eleven_multilingual_v2'
}
export const ELEVENLABS_ENDPOINT = 'https://api.elevenlabs.io/v1'
const SPEECH_LOCAL_KEYS='ai-home.speech.local-key.'
const assistantKey=id=>SPEECH_SETTINGS_KEY+'.'+encodeURIComponent(id)
const secretKey=id=>SPEECH_LOCAL_KEYS+encodeURIComponent(id)
const trimmed = value => typeof value === 'string' ? value.trim() : ''

export function speechVoiceScope(settings) {
  const independent=trimmed(settings?.endpoint)
  if(settings?.source==='independent'&&independent){
    if(settings.provider==='elevenlabs'&&trimmed(independent).replace(/\/+$/u,'')===ELEVENLABS_ENDPOINT)return 'elevenlabs'
    return settings.provider+':independent:'+independent.replace(/\/+$/u,'')
  }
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

// Built-in examples from the provider's reference; gateways may expose a subset.
export const SPEECH_COMPATIBLE_PRESETS=[
  {id:'deepinfra-qwen3',label:'DeepInfra · Qwen3-TTS（支持中文）',endpoint:'https://api.deepinfra.com/v1/openai',model:'Qwen/Qwen3-TTS',voice:'Vivian',sample:'你好，这是一段试听语音。'},
  {id:'groq-orpheus',label:'Groq · Orpheus（英语）',endpoint:'https://api.groq.com/openai/v1',model:'canopylabs/orpheus-v1-english',voice:'hannah',sample:'Hello, this is a voice preview.'},
]
const presetVoices=new Map([
  ['Qwen/Qwen3-TTS',['Vivian','Serena','Uncle_Fu','Dylan','Eric','Ryan','Aiden','Ono_Anna','Sohee']],
  ['canopylabs/orpheus-v1-english',['hannah','troy','austin']],
])
function builtinVoiceOptions(settings){
  if(settings?.provider==='elevenlabs')return [{name:'George（官方示例）',voiceId:'JBFqnCBsd6RMkjVDRZzb'}]
  const voices=presetVoices.get(settings?.model)
  if(voices)return voices.map(id=>({name:id,voiceId:id}))
  const silicon=/siliconflow/i.test(settings?.source==='independent'?settings.endpoint:settings?.vendor)
    || /^(?:fishaudio\/fish-speech-1\.5|FunAudioLLM\/CosyVoice2-0\.5B)$/i.test(settings?.model||'')
  if(silicon){
    if(!/^(?:fishaudio\/fish-speech-1\.5|FunAudioLLM\/CosyVoice2-0\.5B)$/i.test(settings?.model||''))return []
    return ['alex','anna','bella','diana'].map(id=>({name:id,voiceId:settings.model+':'+id}))
  }
  return ['alloy','nova','onyx','echo','shimmer','fable'].map(id=>({name:id,voiceId:id}))
}

export function speechVoiceId(settings) {
  return trimmed(settings?.provider==='elevenlabs'?settings?.elevenLabs?.voiceId:settings?.voice)
}

export function withSpeechVoiceId(settings,voiceId) {
  return settings.provider==='elevenlabs'?{...settings,elevenLabs:{...settings.elevenLabs,voiceId}}:{...settings,voice:voiceId}
}

export function availableSpeechVoices(settings,{builtins=false,scoped=false}={}) {
  const scope=speechVoiceScope(settings)
  const current=speechVoiceId(settings)
  const voices=normalizeVoicePresets(settings?.voicePresets).filter(p=>p.scope===scope)
  if(builtins)for(const item of builtinVoiceOptions(settings)){
    if(!voices.some(p=>p.voiceId===item.voiceId))voices.push({...item,scope})
  }
  if(current&&!voices.some(p=>p.voiceId===current))voices.unshift({scope,voiceId:current,name:scoped?'已保存音色':'全局已保存音色'})
  return voices
}

function normalizeSpeechSettings(value) {
  const config = value && typeof value === 'object' ? value : {}
  const official = config.elevenLabs && typeof config.elevenLabs === 'object' ? config.elevenLabs : {}
  return {
    provider:config.provider==='elevenlabs' ? 'elevenlabs' : 'compatible',
    ...(config.source==='vendor'||config.source==='independent'?{source:config.source,endpoint:trimmed(config.endpoint)}:{}),
    ...(Number.isFinite(config.speed)?{speed:Math.max(.75,Math.min(config.provider==='elevenlabs'?1.2:1.5,config.speed))}:{}),
    ...(typeof config.filterDirections==='boolean'?{filterDirections:config.filterDirections}:{}),
    ...(trimmed(config.profileVoiceId)?{profileVoiceId:trimmed(config.profileVoiceId).slice(0,256)}:{}),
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
  centralAssertNoLeftover(storage,'语音设置保存')
  const normalized = normalizeSpeechSettings(settings)
  const previous = storage.getItem(SPEECH_SETTINGS_KEY)
  centralSet(storage,SPEECH_SETTINGS_KEY,JSON.stringify(normalized))
  try {
    if (elevenLabsApiKey !== undefined) {
      const key=trimmed(elevenLabsApiKey)
      if(key) centralSet(storage,ELEVENLABS_KEY,key)
      else centralRemove(storage,ELEVENLABS_KEY)
    }
  } catch (error) {
    try {
      if (previous===null) centralRemove(storage,SPEECH_SETTINGS_KEY,{bypass:'rollback'})
      else centralSet(storage,SPEECH_SETTINGS_KEY,previous,{bypass:'rollback'})
    } catch { /* Report the original storage failure. */ }
    throw error
  }
  return normalized
}

export function readAssistantSpeechSettings(assistantId,storage=globalThis.localStorage) {
  try {
    const config=assistantId?JSON.parse(storage.getItem(assistantKey(assistantId))||'null'):null
    if(config&&typeof config==='object'&&!Array.isArray(config)){
      return {settings:normalizeSpeechSettings(config),scoped:true}
    }
  } catch { /* Legacy fallback if scoped data is unavailable. */ }
  const base=readSpeechSettings(storage)
  const profileVoiceId=readAssistantVoiceId(assistantId,storage)
  return {settings:{...base,...(profileVoiceId?{profileVoiceId}:{})},scoped:false}
}

export function setAssistantSpeechVoice(assistantId,voiceId,storage=globalThis.localStorage) {
  centralAssertNoLeftover(storage,'助手音色保存')
  const {settings,scoped}=readAssistantSpeechSettings(assistantId,storage)
  if(!scoped){
    writeAssistantVoiceId(assistantId,voiceId,storage)
    return
  }
  centralSet(storage,assistantKey(assistantId),JSON.stringify(normalizeSpeechSettings({...settings,profileVoiceId:voiceId})))
}

export function normalizeSpeechEndpoint(raw,allowPublicHttp=false) {
  let url
  try{url=new URL(trimmed(raw))}catch{return ''}
  if(!['http:','https:'].includes(url.protocol)||!url.hostname||url.username||url.password||url.search||url.hash)return ''
  const host=url.hostname.toLowerCase().replace(/\.$/u,'')
  const [a,b]=host.split('.').map(Number)
  const local=host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host==='[::1]'||
    /^\[(?:fc|fd)[0-9a-f]{2}:/iu.test(host)||(/^\d+(?:\.\d+){3}$/u.test(host)&&(a===127||a===10||a===192&&b===168||a===172&&b>=16&&b<=31))
  if(!allowPublicHttp&&url.protocol==='http:'&&!local)return ''
  return url.origin+url.pathname.replace(/\/+$/u,'')
}

function independentEndpoint(settings) {
  return normalizeSpeechEndpoint(settings.endpoint || (settings.provider==='elevenlabs'?ELEVENLABS_ENDPOINT:''))
}

function independentBinding(settings) {
  const endpoint=independentEndpoint(settings)
  return endpoint?settings.provider+' '+endpoint:''
}

export function readAssistantSpeechKey(assistantId,settings,storage=globalThis.localStorage) {
  if(!assistantId)return settings.provider==='elevenlabs'?readElevenLabsKey(storage):''
  const {scoped}=readAssistantSpeechSettings(assistantId,storage)
  const binding=independentBinding(settings)
  if(!scoped&&binding==='elevenlabs '+ELEVENLABS_ENDPOINT)return readElevenLabsKey(storage)
  try {
    const slot=JSON.parse(storage.getItem(secretKey(assistantId))||'null')
    return binding&&slot?.binding===binding?trimmed(slot.value):''
  }catch{return ''}
}

export function saveAssistantSpeechSettings(assistantId,settings,{apiKey,storage=globalThis.localStorage}={}) {
  if(!assistantId)return saveSpeechSettings(settings,{elevenLabsApiKey:apiKey,storage})
  // journal 禁写（rescan 82c0 P1-2 同类全扫）：助手语音配置与
  // 独立密钥写/删恢复未完成不落盘拼代（此前只有全局路有守卫）。
  centralAssertNoLeftover(storage,'助手语音设置保存')
  const normalized=normalizeSpeechSettings({...settings,source:settings.source || (settings.provider==='elevenlabs'?'independent':'vendor')})
  const slot=assistantKey(assistantId)
  const previous=storage.getItem(slot)
  centralSet(storage,slot,JSON.stringify(normalized))
  try {
    if(apiKey!==undefined&&normalized.source==='independent'){
      const binding=independentBinding(normalized),value=trimmed(apiKey)
      if(binding&&value)centralSet(storage,secretKey(assistantId),JSON.stringify({binding,value}))
      else centralRemove(storage,secretKey(assistantId))
    }
  }catch(error){
    try{if(previous===null)centralRemove(storage,slot,{bypass:'rollback'});else centralSet(storage,slot,previous,{bypass:'rollback'})}catch{ /* Keep the original error. */ }
    throw error
  }
  return normalized
}

const emojiAndOrnaments = /(?:[#*0-9]\uFE0F?\u20E3|\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\u200D\uFE0E\uFE0F]|[\u{E0020}-\u{E007F}]|[☆★♡♥♬♪♫♩◆◇■□▪▫✧✦])/gu

// Remove stage directions from speech without changing the original chat text.
const elevenAudioTags=new Set(['singing','singing quickly','laughs','laughing','sighs','whispers','whispering','shouts','shouting','clears throat','curious','crying','mischievously'])
export function cleanSpeechText(text,allowAudioTags=false) {
  const withoutActions = String(text ?? '').replace(emojiAndOrnaments,'').replace(/(?<![*＊])([*＊])[^*＊\n]+\1(?![*＊])/gu,' ')
  let depth=0, spoken=''
  for(let i=0;i<withoutActions.length;i++) {
    const char=withoutActions[i]
    if(allowAudioTags&&!depth&&char==='['){
      const tag=/^\[([a-z]+(?: [a-z]+){0,2})\]/iu.exec(withoutActions.slice(i,i+32))
      if(tag&&elevenAudioTags.has(tag[1].toLowerCase())){
        spoken+='['+tag[1].toLowerCase()+']'
        i+=tag[0].length-1
        continue
      }
    }
    if(char==='('||char==='（'||char==='['||char==='【'||char==='［') { if(!depth)spoken+=' ';depth++;continue }
    if(char===')'||char==='）'||char===']'||char==='】'||char==='］') { if(depth)depth--;continue }
    if(!depth)spoken+=char
  }
  return spoken
    .replace(/[*＊]+/gu,'')
    .replace(/\s+/gu,' ')
    .replace(/\s+([，。！？、：；…,.!?;:])/gu,'$1')
    .trim()
}

function requireSpokenText(value,filter=true,allowAudioTags=false) {
  const text=filter?cleanSpeechText(value,allowAudioTags):trimmed(value)
  const words=filter&&allowAudioTags?text.replace(/\[[a-z]+(?: [a-z]+){0,2}\]/giu,''):text
  if(!/[\p{L}\p{N}]/u.test(words)) throw new Error(filter?'没有可朗读的内容。括号动作、表情和装饰不会读出。':'没有可朗读的内容。')
  return text
}

function compatibleVoice(config,vendor){
  const value=config.voice||SPEECH_COMPATIBLE_PRESETS.find(item=>item.model===config.model)?.voice||'alloy'
  // Only the official OpenAI endpoint uses the object syntax for custom voice IDs.
  return /^voice_[A-Za-z0-9_-]+$/u.test(value)&&/^https:\/\/api\.openai\.com(?:[:/]|$)/iu.test(vendor.endpoint)?{id:value}:value
}

async function postCompatibleSpeech({vendor,config,text,signal,fetchImpl,onAttempt}) {
  if (!vendor || !trimmed(config?.model)) throw new Error('请选择语音接口并填写模型')
  const endpoint=normalizeSpeechEndpoint(vendor.endpoint,config.source!=='independent')
  if(!endpoint) throw new Error('请填写有效的语音 Base URL')
  const base = (config.source==='independent'||endpoint==='https://api.deepinfra.com/v1/openai')?new URL(endpoint+'/'):new URL('./',modelListUrl({ ...vendor, endpoint, modelsPath: '' }))
  const url = new URL(config.path || 'audio/speech', base)
  if (url.protocol!==base.protocol || url.origin !== base.origin || url.username || url.password) throw new Error('接口路径必须属于所选供应商')
  // 多 Key 统一顺序（并12）：备用先用、主号兜底，额度/鉴权/限流换下一把。
  const keys=[...new Set(orderedKeys(vendor.keys).map(item=>item.value).filter(value=>value&&!/[\r\n]/u.test(value)))]
  if (!keys.length) throw new Error('请填写有效的语音 API Key')
  const speed=config.speed??1
  let lastError=null
  // 真发出请求前回调来源（账侧复扫 P1-5）：失败入账靠它；配置
  // 校验没过不回调、不虚记。多 Key 中间尝试只记一笔（P2 不追）。
  try{onAttempt?.({model:config.model.trim(),vendorId:vendor.id,vendor:vendor.name||vendor.id,
    sourceType:config.source==='independent'?'independent':'vendor',endpoint:vendor.endpoint||''})}catch{/* 记账回调不挡合成 */}
  for(let i=0;i<keys.length;i++){
    let response
    try{
      response = await fetchImpl(url.href, {
        method: 'POST', redirect:'error',headers: { Authorization: 'Bearer ' + keys[i], 'Content-Type': 'application/json' },
        body: JSON.stringify({ model:config.model.trim(), input:text, voice:compatibleVoice(config,vendor),...(url.hostname==='api.groq.com'?{response_format:'wav'}:speed!==1?{speed}:{}) }), signal,
      })
    }catch(error){
      if(signal?.aborted)throw error
      lastError=error
      if(i+1<keys.length)continue
      throw error
    }
    if (!response.ok) {
      const detail=await readHttpErrorDetail(response)
      lastError=new Error(friendlyHttpError(response.status,detail,{label:'语音接口',includeHint:false}))
      if(i+1<keys.length&&isRetryableKeyStatus(response.status))continue
      throw lastError
    }
    const audio = await response.blob()
    if (!audio.size) throw new Error('语音接口没有返回音频')
    return audio
  }
  throw lastError||new Error('语音接口请求失败')
}

// 语音模型下拉口径（并15，照生图筛）：已勾选、没隐藏、不是绘图/嵌入，
// 有明确语音命名的只列那些；原生 Claude/Gemini 协议供应商不进语音。
export function speechVendorUsable(vendor){
  if(!vendorAllowsFunction(vendor)||vendor.subscription||vendor.subscriptionAccountId||vendor.subscriptionChannel)return false
  const protocol=providerProtocolOf(vendor)
  return protocol!=='anthropic'&&protocol!=='gemini'
}
const SPEECH_MODEL_RE=/tts|speech|voice|audio|cosyvoice|fish[-_ ]?speech|eleven|orpheus|kokoro|edge[-_ ]?tts/i
export function speechModelOptions(vendor){
  if(!speechVendorUsable(vendor))return []
  const picked=(vendor.models||[]).filter(model=>model.selected&&!model.hidden
    &&specForModel(vendor,model.id).type==='chat')
  const named=picked.filter(model=>SPEECH_MODEL_RE.test(model.id))
  return (named.length?named:picked).map(model=>({value:model.id,label:model.name&&model.name!==model.id?model.name+' · '+model.id:model.id}))
}
// 语音模型阻断原因（复扫 P1-4）：合成前真查隐藏/删除/取消勾选，
// 明说原因不照发。目录整个为空的老手填配置保留（没目录可删）。
export function speechModelBlockReason(vendor, modelId) {
  const models = Array.isArray(vendor?.models) ? vendor.models : []
  const entry = models.find(model => model?.id === modelId)
  if (!entry) return models.length ? '语音模型「' + modelId + '」已被删除，请在语音设置里重新选' : ''
  if (entry.hidden === true) return '语音模型「' + modelId + '」已隐藏，请在语音设置里重新选'
  if (entry.selected !== true) return '语音模型「' + modelId + '」已取消勾选，请在语音设置里重新选'
  return ''
}
// 语音工具真配好才挂（补25，照生图口径）：没配不宣称可用。
export function hasConfiguredSpeech(assistantId,vendors=[],storage=globalThis.localStorage){
  try{
    const {settings:config}=readAssistantSpeechSettings(assistantId,storage)
    if(config.provider==='elevenlabs'){
      const key=readAssistantSpeechKey(assistantId,config,storage)
      const voice=config.profileVoiceId||config.elevenLabs.voiceId
      return !!key&&/^[A-Za-z0-9_-]{1,128}$/u.test(voice||'')
    }
    if(!trimmed(config.model))return false
    if(config.source==='independent')
      return !!normalizeSpeechEndpoint(config.endpoint)&&!!readAssistantSpeechKey(assistantId,config,storage)
    const vendor=(vendors||[]).find(v=>v?.id===config.vendor)
    if(!speechVendorUsable(vendor))return false
    if(!orderedKeys(vendor.keys).some(item=>item.value))return false
    return !speechModelBlockReason(vendor,config.model)
  }catch{return false}
}

// P2-6c：语音合成总超时。接口挂死（连接不断、无响应）时此前
// 只有用户手动停止能解，busy 停在输出中；现在到期 abort 请求
// 并拒绝调用方走失败收尾。60s 对 2000 字合成足够宽裕。
export const SPEECH_SYNTHESIS_TIMEOUT_MS = 60000

// Translate known provider codes without echoing the response, which can contain credentials.
const elevenLabsErrorMessages = new Map([
  ['voice_not_found','找不到这个音色。请在 ElevenLabs 的 My Voices 核对 Voice ID 和账号。'],
  ['invalid_voice_id','Voice ID 不正确。请从 My Voices 复制 ID，不要粘贴链接。'],
  ['voice_access_denied','这把 Key 所属账号无法使用该音色。请检查音色权限。'],
  ['model_not_found','找不到这个语音模型。试试高级选项里的 Flash v2.5。'],
  ['model_access_denied','这把 Key 所属账号无法使用所选语音模型。'],
  ['invalid_model_id','语音模型不受支持。请核对高级选项里的语音模型。'],
  ['invalid_api_key','ElevenLabs 不接受这把 API Key。请重新复制同一账号的 Key。'],
  ['missing_permissions','这把 Key 没有语音合成权限。请检查 ElevenLabs 的 API Key 权限。'],
  ['quota_exceeded','ElevenLabs 的可用额度不足。'],
  ['insufficient_credits','ElevenLabs 的可用额度不足。'],
  ['max_character_limit_exceeded','试听文本超出该语音模型的长度限制。'],
  ['text_too_long','试听文本超出该语音模型的长度限制。'],
])
function elevenLabsResponseError(status,body){
  let shape
  try {shape=JSON.parse(body)} catch { /* Fall back to the safe generic error. */ }
  for(const code of [shape?.detail?.code,shape?.detail?.status,shape?.error?.code,shape?.code,shape?.status]){
    const clue=elevenLabsErrorMessages.get(code)
    if(clue)return 'ElevenLabs（HTTP '+status+'）：'+clue
  }
  return friendlyHttpError(status,body,{label:'ElevenLabs',includeHint:false})
}

/** Resolve credentials and settings for the originating assistant at request time. */
export async function synthesizeConfiguredSpeech(args) {
  return runWithPipelineTimeout(
    pipelineSignal => synthesizeConfiguredSpeechInner({ ...args, signal: pipelineSignal }),
    { timeoutMs: args?.timeoutMs ?? SPEECH_SYNTHESIS_TIMEOUT_MS, signal: args?.signal, label: '语音合成' })
}
async function synthesizeConfiguredSpeechInner({vendors=[],text:rawText,assistantId,voiceId,signal,fetchImpl=directModelFetch,
  settings,apiKey,elevenLabsApiKey,storage=globalThis.localStorage,onAttempt}) {
  signal?.throwIfAborted()
  const config = settings===undefined ? readAssistantSpeechSettings(assistantId,storage).settings : normalizeSpeechSettings(settings)
  const text = requireSpokenText(rawText,config.filterDirections!==false,config.provider==='elevenlabs'&&['eleven_v3','eleven_v4'].includes(config.elevenLabs.model))
  const voiceOverride = trimmed(voiceId) || config.profileVoiceId
  const getKey=()=>trimmed(apiKey??elevenLabsApiKey??readAssistantSpeechKey(assistantId,config,storage))
  if(config.provider==='elevenlabs') {
    const key=getKey()
    if(!key || /[\r\n]/u.test(key)) throw new Error('请填写有效的 ElevenLabs API Key')
    const selectedVoice=voiceOverride || config.elevenLabs.voiceId
    if(!/^[A-Za-z0-9_-]{1,128}$/u.test(selectedVoice)) throw new Error('请填写 ElevenLabs 的 Voice ID，不要粘贴网址')
    const model=config.elevenLabs.model, speed=config.speed??1
    const endpoint=config.source==='independent'?independentEndpoint(config):ELEVENLABS_ENDPOINT
    if(!endpoint) throw new Error('请填写有效的语音 Base URL')
    try{onAttempt?.({model,vendorId:'elevenlabs',vendor:'ElevenLabs',sourceType:'credits',endpoint})}catch{/* 记账回调不挡合成 */}
    const response=await fetchImpl(endpoint+'/text-to-speech/'+encodeURIComponent(selectedVoice),{
      method:'POST',redirect:'error',signal,
      headers:{'xi-api-key':key,'Content-Type':'application/json',Accept:'audio/mpeg'},
      body:JSON.stringify({text,model_id:model,...(speed!==1&&elevenLabsSupportsSpeed(model)?{voice_settings:{speed}}:{})}),
    })
    if(!response.ok) throw new Error(elevenLabsResponseError(response.status,await readHttpErrorDetail(response)))
    const decoded=await response.blob()
    if(!decoded.size) throw new Error('ElevenLabs 未返回音频')
    const audio=await generatedVoiceFile(decoded)
    signal?.throwIfAborted()
    return {audio,text,model,vendorId:'elevenlabs',vendor:'ElevenLabs',sourceType:'credits',endpoint}
  }
  let vendor
  if (config.source==='independent') {
    vendor={id:'speech-custom',name:'独立语音接口',endpoint:config.endpoint,keys:[{value:getKey(),enabled:true}]}
  } else {
    vendor=vendors.find(v=>v?.id===config.vendor)
    if (!vendor) throw new Error('语音供应商已被删除，请在语音设置里重新选')
    if (!speechVendorUsable(vendor))
      throw new Error('语音供应商「' + (vendor.name || vendor.id) + '」现在'
        + (vendor.hidden ? '已隐藏' : vendor.enabled === false ? '已停用' : '不能用于语音')
        + '，请在语音设置里重新选')
    const blockReason=speechModelBlockReason(vendor,config.model)
    if (blockReason) throw new Error(blockReason)
  }
  const audio=await postCompatibleSpeech({vendor,config:{...config,voice:voiceOverride||config.voice},text,signal,fetchImpl,onAttempt})
  signal?.throwIfAborted()
  return {audio,text,model:config.model,vendorId:vendor.id,vendor:vendor.name||vendor.id,sourceType:config.source==='independent'?'independent':'vendor',endpoint:vendor.endpoint||''}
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
  if (!format && (!type || type === 'application/octet-stream' || type === 'binary/octet-stream' || type === 'application/audio' || type === 'audio')) {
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
