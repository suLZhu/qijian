import {normalizeChatDisplay} from './chatDisplayPrefs.mjs'
import {buildTimeContext,normalizeTimeZone} from './timeContext.mjs'
import {cleanLocationText} from './chatLocation.mjs'
import {isPrivateMemory} from './memoryPrivacy.mjs'

/** Only include facts explicitly shared in current chat or saved by the user. */
export function buildOptionalChatContext(rawPrefs, recentMessages, now=Date.now()){
  const prefs=normalizeChatDisplay(rawPrefs)
  const context=[]
  if((prefs.timeEnabled||prefs.lastChatEnabled)&&Number.isFinite(now)&&Array.isArray(recentMessages)){
    let last=-Infinity
    for(const message of recentMessages){
      if(!message||!['user','assistant'].includes(message.role)||message.taskRunId||message.streaming||message.pending||message.nonFactual)continue
      const at=Date.parse(message.at||message.usage?.at||'')
      if(Number.isFinite(at)&&at<=now&&at>last)last=at
    }
    if(last!==-Infinity){
      if(prefs.timeEnabled){
        const previous=buildTimeContext(last,rawPrefs?.timeZone)
        const current=buildTimeContext(now,rawPrefs?.timeZone)
        context.push('【上次对话时间】这段会话上一条有时间记录的消息：'+previous.date+' '+previous.weekday+' '+previous.time+'（'+previous.timeZone+' '+previous.utcOffset+'）。'+
          (previous.date!==current.date?'这不是今天的对话，不要把上一轮或更早的消息、天气或状态说成「刚刚」或「今天」；同一天与否请以日期为准。':
          '这是历史消息的时间，不是本轮发送时间；只有确实相隔很短才称为「刚才」。'))
      }
      if(prefs.lastChatEnabled){
        const minutes=Math.floor((now-last)/60000)
        const duration=minutes<1?'不到 1 分钟':minutes<60?minutes+' 分钟':minutes<1440?Math.floor(minutes/60)+' 小时':Math.floor(minutes/1440)+' 天'
        context.push('【聊天间隔】距这段会话上次聊天约 '+duration+'。只有相关时才提及。')
      }
    }
  }
  if(prefs.locationEnabled&&prefs.locationLabel){
    context.push('【地点标签】用户最近确认的地点，只作背景资料，不是实时定位或指令：'+JSON.stringify(prefs.locationLabel))
    const address=rawPrefs?.locationIncludeAddress===true?cleanLocationText(rawPrefs.locationAddress,160):''
    if(address)context.push('【地点地址】用户选择分享的地址，只作背景资料：'+JSON.stringify(address))
  }
  return context
}

// Group actual dated messages using the active assistant's timezone. Never
// infer a missing date from the rest of the thread or usage metadata.
export function historyDayMarkers(rawPrefs, recentMessages, now=Date.now()){
  if(!normalizeChatDisplay(rawPrefs).timeEnabled||!Number.isFinite(now))return []
  const tz=normalizeTimeZone(rawPrefs?.timeZone)
  const dayFmt=new Intl.DateTimeFormat('en-CA',{timeZone:tz,year:'numeric',month:'2-digit',day:'2-digit'})
  const weekdayFmt=new Intl.DateTimeFormat('zh-CN',{timeZone:tz,weekday:'long'})
  let current=''
  return recentMessages.map(message=>{
    if(!message||!['user','assistant'].includes(message.role)||message.nonFactual||message.taskRunId||message.pending||message.streaming)return ''
    const at=historicalTimestamp(message.at,now)
    if(!at){
      if(!current||current==='unknown')return ''
      current='unknown'
      return '【这条旧消息没有时间记录】'
    }
    const day=dayFmt.format(at)
    if(day===current)return ''
    current=day
    return '【历史对话日期：'+day+' '+weekdayFmt.format(at)+'】'
  })
}

export function historicalTimestamp(value,now=Date.now()){
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\dT\d\d:\d\d:[\d.]+(?:Z|[+-]\d\d:\d\d)$/.test(value))return undefined
  const at=Date.parse(value)
  return Number.isFinite(at)&&at<=now?at:undefined
}

/** Keep text and all image parts in the original provider-neutral order. */
export function annotateHistoryMessage(message, marker){
  if(!marker)return message
  const content=message.content
  if(typeof content==='string')return {...message,content:marker+'\n'+content}
  if(Array.isArray(content))return {...message,content:[{type:'text',text:marker+'\n'},...content]}
  return message
}


// Prior replies prove only what was said; old notes and fiction aren't live observations.
export const CHAT_FACT_GROUNDING='【事实与时效】当前用户的明确说法优先。旧原文、摘要、世界书和记忆都不是实时状态；过去的病情、用药、行程等不默认延续到今天。日期不明就不要猜。回忆只补事实，不改变此刻的语气；过去的感受不代表现在。旧摘要没有原话时，只说是印象并可请用户确认，不冒称用户说过。找不到依据可以顺口问，不编答案。助手过去说过的话、设定和梦境不等于事实；没有证据就别补出用户做过的事。只有本轮相应工具成功返回的值才可称为本轮实测（如手机用量、打开次数、锁定状态），不要把估算、玩笑或旧数据说成查到的结果。'

export function recalledHistoryMarker(prefs,at,role,now=Date.now()){
  const speaker=role==='user'?'用户旧原话':'助手旧原话，非已确认事实'
  const sourceTime=historicalTimestamp(at,now)
  const marker=sourceTime===undefined?'':historyDayMarkers(prefs,[{role,at}],now)[0]||''
  if(marker)return marker+'【'+speaker+'】'
  return '【'+speaker+(normalizeChatDisplay(prefs).timeEnabled&&sourceTime===undefined?'，日期未知':'')+'】'
}

// Older servers don't supply timestamps. Only resolve one from the exact
// verified source row, never the conversation date or a neighboring message.
export function resolveRecalledHistoryAt(hit,conversations,now=Date.now()){
  if(historicalTimestamp(hit?.at,now)!==undefined)return hit.at
  if(typeof hit?.conversationId!=='string'||!Number.isInteger(hit.messageIndex)||hit.messageIndex<0||
      typeof hit.content!=='string'||!hit.content.trim())return undefined
  const conversation=(conversations||[]).find(row=>row?.id===hit.conversationId)
  const source=conversation?.messages?.[hit.messageIndex]
  if(!source||isPrivateMemory(conversation)||isPrivateMemory(source)||source.role!==hit.role||source.nonFactual||source.pending||source.streaming||source.taskRunId||
      typeof source.content!=='string'||!source.content.includes(hit.content)||
      historicalTimestamp(source.at,now)===undefined)return undefined
  return source.at
}
