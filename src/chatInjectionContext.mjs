import {normalizeChatDisplay} from './chatDisplayPrefs.mjs'
import {buildTimeContext,normalizeTimeZone} from './timeContext.mjs'
import {cleanLocationText} from './chatLocation.mjs'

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
