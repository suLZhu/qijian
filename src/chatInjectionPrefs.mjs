import {loadChatDisplay,normalizeChatDisplay} from './chatDisplayPrefs.mjs'
import {normalizeTimeZone} from './timeContext.mjs'
import {cleanLocationText,normalizeLocationPlaces} from './chatLocation.mjs'
import {readStoredJsonGuarded} from './corruptBackup.mjs'
import {centralSet,centralAssertNoLeftover} from './centralWriteGate.mjs'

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
  const store=storage??globalThis.localStorage
  // 全局时区影子已退役：旧 ai-home.timeZone 只作迁移读——助手还没
  // 存过自己的注入时区时沿用旧值，存过以助手自己的为准；键本身
  // 不删，存量不毁。显式传 legacyTimeZone 时以传入为准（测试/旧调用）。
  let legacyZone=legacyTimeZone
  if(legacyZone===undefined){
    try{const raw=JSON.parse(store?.getItem('ai-home.timeZone')||'""');legacyZone=typeof raw==='string'?raw:''}catch{legacyZone=''}
  }
  const legacy=normalize(loadChatDisplay(),legacyZone)
  try{
    const all=readAll(store)
    const scoped=Object.hasOwn(all,assistantId)?all[assistantId]:null
    return scoped&&typeof scoped==='object'?normalize({...legacy,...scoped},legacyZone):legacy
  }catch{return legacy}
}

export function saveChatInjection(assistantId,value,storage){
  if(!assistantId)throw Error('未选中助手。')
  const store=storage??globalThis.localStorage
  if(!store)throw Error('本机设置暂不可写入。')
  // journal 禁写（rescan 82c0 P1-2）：恢复未完成不落盘拼代，
  // 抛错由设置页明示「未能保存」。
  centralAssertNoLeftover(store,'聊天注入设置保存')
  const saved=normalize(value)
  // 显式标记（设置小件进瘦包合并恢复用）：与该助手现存值不同的
  // 字段记时间戳，合并恢复时本机显式值优先（定位关了不被旧包
  // 冲回开）；存量无标记按默认值推断。
  const all=readAll(store)
  // 对比基准是当前生效值（旧全局叠助手专属），只把这次真改的
  // 字段标显式，不把继承来的默认值误标成本机决定。
  const previous=loadChatInjection(assistantId,undefined,store)
  let explicit={}
  if(all[assistantId]&&typeof all[assistantId]==='object'&&all[assistantId]._explicit&&typeof all[assistantId]._explicit==='object')
    explicit={...all[assistantId]._explicit}
  for(const key of Object.keys(saved))
    if(JSON.stringify(saved[key])!==JSON.stringify(previous[key]))explicit[key]=Date.now()
  if(Object.keys(explicit).length)saved._explicit=explicit
  const next={...all,[assistantId]:saved}
  centralSet(store,CHAT_INJECTION_KEY,JSON.stringify(next),{validate:v=>!!v&&typeof v==='object'&&!Array.isArray(v)})
  return saved
}

// 面板闸门与 App 同口径：助手自己的注入时区（旧全局键迁移读在
// loadChatInjection 一处），不再面板按设备时区、App 按配置时区各算。
export function configuredTimeZone(assistantId,storage){
  return loadChatInjection(assistantId,undefined,storage).timeZone
}
