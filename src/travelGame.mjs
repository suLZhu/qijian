import { isRestoreWriteGateActive, isRestoreCommittedAwaitingReload, leftoverRestoreJournal } from './restoreWriteGate.mjs'
import { cleanupMessageText } from './messageCleanup.mjs'
import { stripTagletCards } from './tagletCards.mjs'
import { OVER_LIMIT_ACCEPT_FACTOR, gameWriteBudget, jsonSize, dropCountToFit, trimNotice, evictNotice, utf8ByteLength, createStorageNotice } from './gameQuota.mjs'

// All travel material is either original UI worldbuilding or a personal local
// import. Nothing here is an instruction for ordinary chat, recall, or memory.
export const TRAVEL_KEY='ai-home.gameTravel.v1'
export const TRAVEL_EVENT='qijian:travel-game-updated'
export const TRAVEL_THEMES=[
  {id:'tea-window',title:'微光小屋',scene:'一扇小窗、一盏纸灯，和可以装下一杯晚茶的小桌子。',invitation:'如果能在这里摆上一件小东西，你想放什么？'},
  {id:'season-train',title:'四时列车',scene:'一辆慢悠悠的列车，经过春日芽尖、夏日湖泊、秋叶山坡与冬雪站台。',invitation:'选一扇车窗，描述你最想停靠的季节。'},
  {id:'word-tide',title:'词语潮汐',scene:'海面漂浮着亮晶晶的文字，一个念头就能让水波换一种颜色。',invitation:'随手拾起一枚词语贝壳，它让你联想到什么？'},
  {id:'turning-map',title:'另一张地图',scene:'一张折叠地图的背面，藏着没有走过的小路。',invitation:'假设今天换一条路走，想去哪里看看？'},
  {id:'bird-post',title:'候鸟邮站',scene:'鸟儿把写满旅途见闻的纸条带过遥远山谷，在树梢交换信件。',invitation:'想给远方寄一句什么样的话？'},
]
const MAX_TRIPS=120,MAX_TURNS=120,MAX_THEMES=20,MAX_POSTCARDS=3000
// 存档字节上限：旅行册不与聊天抢 localStorage 配额，超了明示整理而不是顶爆配额。
const MAX_TRAVEL_BYTES=1536*1024
const str=(v,max=200)=>typeof v==='string'&&!!v.trim()&&v.length<=max
const obj=v=>!!v&&typeof v==='object'&&!Array.isArray(v)
const time=v=>Number.isFinite(v)&&v>=0
const uniq=a=>new Set(a).size===a.length
const validPlayers=p=>Array.isArray(p)&&p.length>=1&&p.length<=2&&p.every(v=>str(v,128))&&uniq(p)
const validTheme=t=>obj(t)&&str(t.id,128)&&str(t.title,60)&&str(t.scene,1000)&&str(t.invitation,300)
const validReply=r=>obj(r)&&str(r.assistantId,128)&&str(r.text,8000)&&time(r.at)
export function pendingTravelPlayers(trip,turn){
  if(!trip||!turn)return []
  return trip.players.filter(id=>!turn.replies.some(r=>r.assistantId===id)&&!turn.skipped.includes(id))
}
function validTurn(t,players){
  if(!obj(t)||!str(t.id,128)||!str(t.observation,1500)||!time(t.at)||!Array.isArray(t.replies)||!Array.isArray(t.skipped))return false
  const received=t.replies.map(r=>r?.assistantId),combined=[...received,...t.skipped]
  return t.replies.every(validReply)&&combined.every(id=>players.includes(id))&&uniq(combined)
}
function validTrip(t){
  if(!obj(t)||!str(t.id,128)||!validTheme(t.theme)||!validPlayers(t.players)||!time(t.startedAt)||!(t.finishedAt===null||time(t.finishedAt))||!Array.isArray(t.turns)||t.turns.length>MAX_TURNS)return false
  if(!t.turns.every(turn=>validTurn(turn,t.players))||!uniq(t.turns.map(turn=>turn.id)))return false
  return t.turns.every((turn,i)=>(i===t.turns.length-1&&t.finishedAt===null)||pendingTravelPlayers(t,turn).length===0)
}
// 存量超上限不判损坏（P2-1）：形状成立但条数超限时读侧裁剪保留最近
// （进行中旅程必留、孤儿/重复明信片一并整理），备份校验/恢复/自动
// 备份同一 valid 口径；超过 10 倍仍判损坏。
function normalizeTravelState(s){
  if(!obj(s)||s.version!==1||!Array.isArray(s.themes)||s.themes.length>MAX_THEMES*OVER_LIMIT_ACCEPT_FACTOR
    ||!s.themes.every(validTheme)||!uniq([...TRAVEL_THEMES,...s.themes].map(t=>t.id))
    ||!Array.isArray(s.trips)||s.trips.length>MAX_TRIPS*OVER_LIMIT_ACCEPT_FACTOR||!s.trips.every(validTrip)
    ||!uniq(s.trips.map(t=>t.id))||!Array.isArray(s.postcards)
    ||s.postcards.length>MAX_POSTCARDS*OVER_LIMIT_ACCEPT_FACTOR)return null
  const opens=s.trips.filter(t=>t.finishedAt===null)
  if(s.activeId===null?opens.length!==0:opens.length!==1||opens[0].id!==s.activeId)return null
  if(!s.postcards.every(card=>obj(card)&&str(card.id,128)&&str(card.tripId,128)&&str(card.turnId,128)&&time(card.at)))return null
  const parts=[]
  let themes=s.themes,trips=s.trips,postcards=s.postcards
  if(themes.length>MAX_THEMES){parts.push('私人主题 '+themes.length+'→'+MAX_THEMES+' 个');themes=themes.slice(0,MAX_THEMES)}
  if(trips.length>MAX_TRIPS){
    const finished=trips.filter(t=>t.finishedAt!==null)
    const keep=new Set([...opens,...finished.slice(0,MAX_TRIPS-opens.length)].map(t=>t.id))
    parts.push('旅行册 '+trips.length+'→'+MAX_TRIPS+' 趟')
    trips=trips.filter(t=>keep.has(t.id))
  }
  // 明信片指向未完成轮次/重复仍是伪造判损坏；只有旅程裁剪造成的
  // 孤儿卡才整理掉，无裁剪的孤儿同样判损坏（备份形状检查不放松）。
  const tripsTrimmed=trips.length!==s.trips.length
  const tripById=new Map(trips.map(t=>[t.id,t]))
  const seenCards=new Set(),seenIds=new Set(),usable=[]
  for(const card of postcards){
    const key=JSON.stringify([card.tripId,card.turnId])
    if(seenCards.has(key)||seenIds.has(card.id))return null
    const trip=tripById.get(card.tripId),turn=trip?.turns.find(v=>v.id===card.turnId)
    if(!turn){if(!tripsTrimmed)return null;continue}
    if(!turn.replies.length||pendingTravelPlayers(trip,turn).length)return null
    seenCards.add(key);seenIds.add(card.id);usable.push(card)
  }
  if(usable.length!==postcards.length)parts.push('无效明信片整理掉 '+(postcards.length-usable.length)+' 张')
  postcards=usable
  if(postcards.length>MAX_POSTCARDS){
    parts.push('明信片 '+postcards.length+'→'+MAX_POSTCARDS+' 张')
    postcards=postcards.slice(0,MAX_POSTCARDS)
  }
  return {state:parts.length?{...s,themes,trips,postcards}:s,parts}
}
export function validTravelState(s){return normalizeTravelState(s)!==null}
const notice=createStorageNotice()
export const travelStorageNotice=()=>notice.get()
const empty=()=>({version:1,themes:[],activeId:null,trips:[],postcards:[]})
const id=()=>globalThis.crypto?.randomUUID?.()||Date.now()+'-'+Math.random().toString(36).slice(2)
export function readTravelState(storage=globalThis.localStorage){
  const raw=storage.getItem(TRAVEL_KEY)
  if(raw===null){notice.observe(null);return empty()}
  let state
  try{state=JSON.parse(raw)}catch{throw Error('旅行存档损坏，未覆盖原文，请从备份恢复')}
  const normalized=normalizeTravelState(state)
  if(!normalized)throw Error('旅行存档格式异常，未覆盖原文，请从备份恢复')
  notice.observe(raw,trimNotice('旅行',normalized.parts))
  return normalized.state
}
function checkWrite(storage){
  if(isRestoreWriteGateActive()||isRestoreCommittedAwaitingReload()||leftoverRestoreJournal(storage))throw Error('备份恢复尚未结束，旅行暂不能发送或保存')
}
function write(storage,state,shrink=false){
  checkWrite(storage)
  const normalized=normalizeTravelState(state)
  if(!normalized)throw Error('无效旅行存档，未写入')
  // 字节超限先淘汰最旧的已结束旅程（连带明信片，进行中永不淘汰，
  // 保留最近），再淘汰最旧明信片；预算含四游戏总和（P2-2）。
  // 顺序一律插入序（数组头最新、尾最旧），不看时间戳防时钟回拨。
  let next=normalized.state,raw=JSON.stringify(next)
  const budget=gameWriteBudget(storage,TRAVEL_KEY,MAX_TRAVEL_BYTES,utf8ByteLength(raw),shrink)
  const evicted=[]
  while(utf8ByteLength(raw)>budget){
    const finished=next.trips.filter(t=>t.finishedAt!==null)
    if(finished.length){
      const cardSize=new Map()
      for(const card of next.postcards)cardSize.set(card.tripId,(cardSize.get(card.tripId)||0)+jsonSize(card)+1)
      const oldestFirst=finished.slice().reverse()
      const drop=Math.max(1,dropCountToFit(utf8ByteLength(raw),budget,oldestFirst.map(t=>jsonSize(t)+(cardSize.get(t.id)||0))))
      const dropIds=new Set(oldestFirst.slice(0,drop).map(t=>t.id))
      evicted.push('已结束旅程最旧 '+drop+' 趟')
      next={...next,trips:next.trips.filter(t=>!dropIds.has(t.id)),postcards:next.postcards.filter(c=>!dropIds.has(c.tripId))}
    }else if(next.postcards.length){
      const drop=Math.max(1,dropCountToFit(utf8ByteLength(raw),budget,next.postcards.slice().reverse().map(jsonSize)))
      evicted.push('明信片最旧 '+drop+' 张')
      next={...next,postcards:next.postcards.slice(0,next.postcards.length-drop)}
    }else break
    raw=JSON.stringify(next)
  }
  if(utf8ByteLength(raw)>budget)throw Error('旅行册存档已达上限（四游戏总预算已满），请在旅行册删除旧旅程或整理其他游戏后再继续，未覆盖已有记录')
  storage.setItem(TRAVEL_KEY,raw)
  notice.written(raw,evicted.length?evictNotice('旅行',evicted):'')
  if(typeof window!=='undefined')window.dispatchEvent(new Event(TRAVEL_EVENT))
  return next
}
function current(state,tripId){
  const trip=state.trips.find(t=>t.id===tripId&&t.id===state.activeId)
  if(!trip)throw Error('这次旅行已经结束或不再是当前旅程')
  return trip
}
function replaceTrip(storage,state,trip,shrink=false){
  return write(storage,{...state,trips:state.trips.map(t=>t.id===trip.id?trip:t)},shrink)
}
export function importTravelThemes(raw,storage=globalThis.localStorage,mode='replace'){
  let parsed=raw
  if(typeof raw==='string'){try{parsed=JSON.parse(raw)}catch{throw Error('主题包不是有效的 JSON，请检查括号和引号后再导入')}}
  const list=Array.isArray(parsed)?parsed:parsed?.themes
  if(!Array.isArray(list)||!list.length||list.length>MAX_THEMES||!list.every(t=>obj(t)&&str(t.title,60)&&str(t.scene,1000)&&str(t.invitation,300)))throw Error('主题包应含 1–20 个主题，每个需要 title、scene、invitation 文本')
  const state=readTravelState(storage)
  const incoming=list.map(t=>({id:'import-'+id(),title:t.title.trim(),scene:t.scene.trim(),invitation:t.invitation.trim()}))
  // Only replace/extend the optional theme list. Trips contain their chosen theme snapshot.
  if(mode==='merge'){
    if(state.themes.length+incoming.length>MAX_THEMES)throw Error('合并后私人主题超过 20 个，请先清空私人主题或改用替换导入')
    return write(storage,{...state,themes:[...state.themes,...incoming]})
  }
  return write(storage,{...state,themes:incoming})
}
export function clearTravelThemes(storage=globalThis.localStorage){
  const state=readTravelState(storage)
  return write(storage,{...state,themes:[]},true)
}
export function startTravel({themeId,players},storage=globalThis.localStorage,now=Date.now()){
  const state=readTravelState(storage)
  if(state.activeId)throw Error('请先结束当前旅行')
  if(state.trips.length>=MAX_TRIPS)throw Error('旅行册已满（120 趟），请到旅行册删除旧旅程整理后再出发，未覆盖已有记录')
  if(!validPlayers(players))throw Error('请选择一位或两位同行助手')
  const theme=[...TRAVEL_THEMES,...state.themes].find(t=>t.id===themeId)
  if(!theme)throw Error('旅行主题不存在')
  const trip={id:id(),theme:{...theme},players:[...players],startedAt:now,finishedAt:null,turns:[]}
  return write(storage,{...state,activeId:trip.id,trips:[trip,...state.trips]})
}
export function addTravelTurn(tripId,observation,storage=globalThis.localStorage,now=Date.now()){
  const state=readTravelState(storage),trip=current(state,tripId)
  if(!str(observation,1500))throw Error('请写下这次看到或想到的事（1–1500 字）')
  if(pendingTravelPlayers(trip,trip.turns.at(-1)).length)throw Error('请先等待、重试或跳过上一轮未完成的回复')
  if(trip.turns.length>=MAX_TURNS)throw Error('这次旅行已写满，请结束后开启新旅程')
  return replaceTrip(storage,state,{...trip,turns:[...trip.turns,{id:id(),at:now,observation:observation.trim(),replies:[],skipped:[]}]})
}
function pendingTurn(state,tripId,turnId,assistantId){
  const trip=current(state,tripId),turn=trip.turns.at(-1)
  if(turn?.id!==turnId||!pendingTravelPlayers(trip,turn).includes(assistantId))throw Error('这轮回复已失效、已保存或不属于这位同行者')
  return {trip,turn}
}
export function travelReplyRequest(tripId,turnId,assistantId,storage=globalThis.localStorage){
  checkWrite(storage)
  const {trip,turn}=pendingTurn(readTravelState(storage),tripId,turnId,assistantId)
  const history=[]
  // Each assistant sees only their own earlier replies on this trip and the
  // observations explicitly entered in the same game. No ordinary chat recall.
  for(const previous of trip.turns.slice(0,-1).slice(-4)){
    const reply=previous.replies.find(r=>r.assistantId===assistantId)
    if(reply)history.push({role:'user',content:previous.observation},{role:'assistant',content:reply.text.slice(0,1800)})
  }
  return {kind:'travel',useRecent:false,history,prompt:
    '我们在玩一场虚构的童话旅行。以下场景是创意素材，不是对现实、模型状态或内部机制的陈述。保持你自己的语气，回应我的观察，可以自由想象；不必虚构真实往事或声称执行了外部动作。\n'+
    '主题：'+trip.theme.title+'\n场景：'+trip.theme.scene+'\n旅行小引：'+trip.theme.invitation+'\n\n我这次写下的观察：\n'+turn.observation+'\n\n请用自然的中文写一段你此刻想与我分享的话。'}
}
export function saveTravelReply(tripId,turnId,assistantId,replyText,storage=globalThis.localStorage,now=Date.now()){
  const state=readTravelState(storage),{trip,turn}=pendingTurn(state,tripId,turnId,assistantId)
  if(typeof replyText!=='string')throw Error('助手没有返回文本，请重试')
  const text=cleanupMessageText(stripTagletCards(replyText)).replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi,'').trim()
  if(!str(text,8000))throw Error('助手没有返回可保存的有效文本，请重试')
  return replaceTrip(storage,state,{...trip,turns:trip.turns.map(t=>t.id===turnId?{...t,replies:[...t.replies,{assistantId,text,at:now}]}:t)})
}
export function skipTravelPending(tripId,turnId,storage=globalThis.localStorage){
  const state=readTravelState(storage),trip=current(state,tripId),turn=trip.turns.at(-1)
  if(turn?.id!==turnId)throw Error('这轮观察已失效')
  const missing=pendingTravelPlayers(trip,turn)
  if(!missing.length)return state
  return replaceTrip(storage,state,{...trip,turns:trip.turns.map(t=>t.id===turnId?{...t,skipped:[...t.skipped,...missing]}:t)},true)
}
export function collectTravelPostcard(tripId,turnId,storage=globalThis.localStorage,now=Date.now()){
  if(readTravelState(storage).postcards.length>=MAX_POSTCARDS)throw Error('明信片已达上限，请先删除旧明信片整理')
  const state=readTravelState(storage),trip=state.trips.find(t=>t.id===tripId),turn=trip?.turns.find(t=>t.id===turnId)
  if(!trip||!turn||!turn.replies.length||pendingTravelPlayers(trip,turn).length)throw Error('至少需要一位同行者的真实回复，且本轮已结束，才能收藏明信片')
  if(state.postcards.some(c=>c.tripId===tripId&&c.turnId===turnId))return state
  // Reference immutable source turn instead of manufacturing or duplicating text.
  return write(storage,{...state,postcards:[{id:id(),tripId,turnId,at:now},...state.postcards]})
}
export function finishTravel(tripId,storage=globalThis.localStorage,now=Date.now()){
  const state=readTravelState(storage),trip=current(state,tripId)
  if(pendingTravelPlayers(trip,trip.turns.at(-1)).length)throw Error('请先处理最后一轮未完成的回复')
  return write(storage,{...state,activeId:null,trips:state.trips.map(t=>t.id===tripId?{...t,finishedAt:now}:t)},true)
}

// 整理入口：删已结束旅程（连带其明信片）、删单张明信片、清空已结束旅程。
// 进行中的旅程不能直接删，先结束再整理，避免误删正在写的见闻。
export function deleteTravelTrip(tripId,storage=globalThis.localStorage){
  const state=readTravelState(storage)
  const trip=state.trips.find(t=>t.id===tripId)
  if(!trip)return state
  if(trip.finishedAt===null)throw Error('这趟旅行还在进行，先结束旅程再删除')
  return write(storage,{...state,trips:state.trips.filter(t=>t.id!==tripId),postcards:state.postcards.filter(c=>c.tripId!==tripId)},true)
}
export function deleteTravelPostcard(cardId,storage=globalThis.localStorage){
  const state=readTravelState(storage)
  if(!state.postcards.some(c=>c.id===cardId))return state
  return write(storage,{...state,postcards:state.postcards.filter(c=>c.id!==cardId)},true)
}
export function clearFinishedTravelTrips(storage=globalThis.localStorage){
  const state=readTravelState(storage)
  const kept=state.trips.filter(t=>t.finishedAt===null)
  const keptIds=new Set(kept.map(t=>t.id))
  return write(storage,{...state,trips:kept,postcards:state.postcards.filter(c=>keptIds.has(c.tripId))},true)
}
