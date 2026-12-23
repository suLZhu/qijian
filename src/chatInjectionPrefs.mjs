import {loadChatDisplay,normalizeChatDisplay} from './chatDisplayPrefs.mjs'
import {normalizeTimeZone} from './timeContext.mjs'
import {cleanLocationText,normalizeLocationPlaces} from './chatLocation.mjs'
import {guardCorruptOverwrite,readStoredJsonGuarded} from './corruptBackup.mjs'
import {assertNoLeftoverRestoreJournal} from './restoreWriteGate.mjs'

export const CHAT_INJECTION_KEY='ai-home.chatInjectionByAssistant'

function readAll(storage){
  // 形状损坏保留原文不当空：旧实现回退 {} 后保存一位助手即抹掉
  // 其他助手的注入配置原文（rescan 82c0 P1-2 同类）。
  const raw=readStoredJsonGuarded(storage,CHAT_INJECTION_KEY,{},v=>!!v&&typeof v==='object'&&!Array.isArray(v)).value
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
  // journal 禁写（rescan 82c0 P1-2）：恢复未完成不落盘拼代，
  // 抛错由设置页明示「未能保存」。
  assertNoLeftoverRestoreJournal(store,'聊天注入设置保存')
  const saved=normalize(value)
  const next={...readAll(store),[assistantId]:saved}
  if(guardCorruptOverwrite(store,CHAT_INJECTION_KEY,next,v=>!!v&&typeof v==='object'&&!Array.isArray(v)).blocked)
    throw Error('已存聊天注入设置损坏且原文无法保留，未保存以免覆盖；请清理存储空间或从备份恢复')
  store.setItem(CHAT_INJECTION_KEY,JSON.stringify(next))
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
