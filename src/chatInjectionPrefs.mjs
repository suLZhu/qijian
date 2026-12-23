import {loadChatDisplay,normalizeChatDisplay} from './chatDisplayPrefs.mjs'
import {normalizeTimeZone} from './timeContext.mjs'
import {cleanLocationText,normalizeLocationPlaces} from './chatLocation.mjs'

export const CHAT_INJECTION_KEY='ai-home.chatInjectionByAssistant'

function readAll(storage){
  const raw=JSON.parse(storage?.getItem(CHAT_INJECTION_KEY)||'{}')
  return raw&&typeof raw==='object'&&!Array.isArray(raw)?raw:{}
}

function normalize(value,timeZone){
  const {timeEnabled,weatherCity,lastChatEnabled,locationEnabled,locationLabel}=normalizeChatDisplay(value)
  return {timeEnabled,weatherCity,lastChatEnabled,locationEnabled,locationLabel,
    locationAddress:cleanLocationText(value?.locationAddress,160),locationIncludeAddress:value?.locationIncludeAddress===true,
    locationPlaces:normalizeLocationPlaces(value?.locationPlaces),
    timeZone:normalizeTimeZone(value?.timeZone||timeZone)}
}

export function loadChatInjection(assistantId,legacyTimeZone,storage){
  const legacy=normalize(loadChatDisplay(),legacyTimeZone)
  try{
    const all=readAll(storage??globalThis.localStorage)
    const scoped=Object.hasOwn(all,assistantId)?all[assistantId]:null
    return scoped&&typeof scoped==='object'?normalize({...legacy,...scoped},legacyTimeZone):legacy
  }catch{return legacy}
}

export function saveChatInjection(assistantId,value,storage){
  if(!assistantId)throw Error('未选中助手。')
  const store=storage??globalThis.localStorage
  if(!store)throw Error('本机设置暂不可写入。')
  const saved=normalize(value)
  store.setItem(CHAT_INJECTION_KEY,JSON.stringify({...readAll(store),[assistantId]:saved}))
  return saved
}

// 面板闸门与 App 同口径：读全局 ai-home.timeZone 再叠助手自己的注入时区，
// 不再面板按设备时区、App 按配置时区各算一份免打扰/今日计数。
export function configuredTimeZone(assistantId,storage){
  const store=storage??globalThis.localStorage
  let legacy=''
  try{legacy=JSON.parse(store?.getItem('ai-home.timeZone')||'""')}catch{}
  return loadChatInjection(assistantId,typeof legacy==='string'?legacy:'',store).timeZone
}
