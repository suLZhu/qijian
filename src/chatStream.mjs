// 私聊与群聊共用的真流式解析：请求 stream:true 后逐行读 SSE，
// content / reasoning / tool_calls 三路增量拼装，90ms 节流上屏。
// 群聊此前是第二套整段 JSON 请求（stream:false + 1800 字截断），
// 现与私聊走同一解析器，不再各写一份。
import {createStreamCleanup} from './messageCleanup.mjs'
import {createChatStreamEndTracker,STREAM_MAX_DELTA_CHARS} from './chatSendState.mjs'
import {readStreamChunkWithIdleTimeout,BACKGROUND_STREAM_IDLE_MS} from './backgroundOutput.mjs'

export const STREAM_PAINT_MS = 90

// 辅助模型响应与同一条读流路径共用实际 usage 帧，不 clone 提前耗尽 SSE。
const streamUsageObservers=new WeakMap()
export function observeChatStreamUsage(response, onUsage){
  streamUsageObservers.set(response,onUsage)
}

// 90ms 节流上屏：高频增量只记最新值，到点刷一次；flush 立即刷
// （流结束/停止时把尾巴补上），cancel 丢弃待刷（回合已收尾）。
export function createStreamPainter(flush,{
  intervalMs=STREAM_PAINT_MS,now=Date.now,
  setTimeoutImpl=setTimeout,clearTimeoutImpl=clearTimeout,
}={}){
  let lastPaint=0
  let timer
  let latest
  let hasLatest=false
  const run=()=>{
    timer=undefined
    if(!hasLatest)return
    hasLatest=false
    lastPaint=now()
    flush(latest)
  }
  return {
    queue(value){
      latest=value;hasLatest=true
      if(timer!==undefined)return
      const delay=Math.max(0,intervalMs-(now()-lastPaint))
      timer=setTimeoutImpl(run,delay)
    },
    flush(){
      if(timer!==undefined){clearTimeoutImpl(timer);timer=undefined}
      run()
    },
    cancel(){
      if(timer!==undefined){clearTimeoutImpl(timer);timer=undefined}
      hasLatest=false;latest=undefined
    },
    get pending(){return timer!==undefined||hasLatest},
  }
}

const textOf=value=>{
  if(typeof value==='string')return value
  if(Array.isArray(value))return value.map(item=>typeof item?.text==='string'?item.text:'').join('')
  return ''
}

// 个别网关无视 stream:true 直接回整份 JSON：按一帧增量处理，
// 正文/思考/工具照常拼装，不另开整段请求路径。
function jsonFrame(data){
  const choice=data?.choices?.[0]
  const message=choice?.message||{}
  return {
    usage:data?.usage,
    choices:[{
      finish_reason:choice?.finish_reason??choice?.finishReason,
      delta:{
        content:message.content??choice?.text??data?.content,
        reasoning_content:message.reasoning_content??message.reasoning,
        tool_calls:Array.isArray(message.tool_calls)?message.tool_calls.map((call,index)=>({index,...call})):message.tool_calls,
      },
    }],
  }
}

/**
 * 读一轮流式响应。onDelta({content,reasoning,contentDelta,
 * reasoningDelta}) 收到本轮累计正文/思考（已清洗）；onChunk(chunk)
 * 收到每帧原文（用量统计等）。返回本轮
 * {content,reasoning,toolCalls,finishReason}。
 * 停止（signal abort）原样抛，调用方凭已收到的增量保留半截。
 */
export async function readChatStream(response,{onDelta,onChunk}={}){
  if(!response?.body)throw new Error('当前浏览器未提供流式响应读取能力')
  const usageObserver=streamUsageObservers.get(response)
  streamUsageObservers.delete(response)
  let usage={}
  // 流是否完整走完（账侧复扫 P1-4）：中途断/报错/abort 时用量回调
  // 必须带 ok:false，此前 finally 无条件回调、辅助侧写死成功，
  // 流断被记成成功调用。finish 后关流宽限走正常返回，算成功。
  let streamOk=false
  try {
  const contentCleanup=createStreamCleanup()
  const reasoningCleanup=createStreamCleanup()
  const streamEnd=createChatStreamEndTracker()
  let content=''
  let reasoning=''
  let finishReason=''
  const calls={}
  const applyChunk=chunk=>{
    if(chunk?.error)throw new Error(typeof chunk.error==='string'?chunk.error:chunk.error.message||'模型输出中断')
    if(usageObserver&&chunk?.usage&&typeof chunk.usage==='object')usage={...usage,...chunk.usage}
    onChunk?.(chunk)
    const finish=chunk.choices?.[0]?.finish_reason??chunk.choices?.[0]?.finishReason
    if(typeof finish==='string'&&finish)finishReason=finish
    const delta=chunk.choices?.[0]?.delta||{}
    const thinkPiece=textOf(delta.reasoning_content??delta.reasoning)
    const piece=textOf(delta.content)
    let contentDelta=''
    let reasoningDelta=''
    if(thinkPiece){
      reasoningDelta=reasoningCleanup.push(thinkPiece)
      reasoning+=reasoningDelta
    }
    if(piece){
      contentDelta=contentCleanup.push(piece)
      content+=contentDelta
    }
    if(contentDelta||reasoningDelta)onDelta?.({content,reasoning,contentDelta,reasoningDelta})
    for(const call of (delta.tool_calls||[])){
      const idx=call.index??0
      calls[idx]??={id:'',type:'function',function:{name:'',arguments:''}}
      // 个别网关每帧重发完整 id/name 而非增量片段：与已拼结果
      // 完全相同时不重复拼（call_1call_1 会让工具结果对不上号）。
      if(call.id&&call.id!==calls[idx].id)calls[idx].id+=call.id
      if(call.type)calls[idx].type=call.type
      if(call.function?.name&&call.function.name!==calls[idx].function.name)
        calls[idx].function.name+=call.function.name
      if(typeof call.function?.arguments==='string')calls[idx].function.arguments+=call.function.arguments
      else if(call.function?.arguments&&typeof call.function.arguments==='object')
        calls[idx].function.arguments=JSON.stringify(call.function.arguments)
    }
    return streamEnd.noteChunk(chunk)
  }
  const contentType=response.headers?.get?.('content-type')||''
  if(/application\/json/i.test(contentType)){
    const data=await response.json().catch(()=>null)
    if(data)applyChunk(jsonFrame(data))
  }else{
    const reader=response.body.getReader()
    const decoder=new TextDecoder()
    let buffer=''
    try{
      streamLines: while(true){
        if(streamEnd.expired()){void reader.cancel().catch(()=>{});break}
        const {value,done}=await readStreamChunkWithIdleTimeout(reader,Math.max(1,streamEnd.idleBudgetMs(BACKGROUND_STREAM_IDLE_MS)))
        buffer+=done?decoder.decode()+'\n':decoder.decode(value,{stream:true})
        // 单行无换行无限涨同样封顶，不等解析出 chunk。
        if(buffer.length>STREAM_MAX_DELTA_CHARS+65536){
          void reader.cancel().catch(()=>{})
          throw new Error('模型输出超过单轮上限（'+STREAM_MAX_DELTA_CHARS+' 字），已停止接收；已收到的部分保留，可重新生成。')
        }
        const lines=buffer.split(/\r?\n/)
        buffer=lines.pop()||''
        for(const line of lines){
          if(!line.startsWith('data:'))continue
          const data=line.slice(5).trim()
          if(!data)continue
          // [DONE] ends the response, even when a proxy leaves its socket open.
          if(data==='[DONE]'){if(!done)void reader.cancel().catch(()=>{});break streamLines}
          let chunk
          try{chunk=JSON.parse(data)}catch{continue}
          // finish 后 usage 已到（无工具尾巴待等）= 本轮完整结束，
          // 不再等可能永不到的 [DONE]；超字符上限也停。
          if(applyChunk(chunk)){if(!done)void reader.cancel().catch(()=>{});break streamLines}
        }
        if(done)break
      }
    }catch(error){
      void reader.cancel().catch(()=>{})
      // finish 已到、只是 [DONE]/关流没来：宽限/总截止到期按正常
      // 结束收尾，不把完整回复报成「回复未完成」。未 finish 的
      // 中断（含用户停止）照常抛。
      if(!(streamEnd.finished&&error?.code==='stream-idle-timeout'))throw error
    }
  }
  // 增量超上限被截——明示未完成（已收到部分由调用方保留）。
  if(streamEnd.capped)throw new Error('模型输出超过单轮上限（'+STREAM_MAX_DELTA_CHARS+' 字），已停止接收；已收到的部分保留，可重新生成。')
  // 本轮流结束：冲刷清洗器缓冲，把暂缓的尾部补回；未闭合的抑制块
  // 由 flush 丢弃，绝不把半截系统注入写进聊天记录或工具请求。
  const contentTail=contentCleanup.flush()
  const reasoningTail=reasoningCleanup.flush()
  if(contentTail||reasoningTail){
    content+=contentTail
    reasoning+=reasoningTail
    onDelta?.({content,reasoning,contentDelta:contentTail,reasoningDelta:reasoningTail})
  }
  const toolCalls=Object.keys(calls).map(k=>calls[Number(k)]).filter(c=>c.id&&c.function.name)
  streamOk=true
  return {content,reasoning,toolCalls,finishReason}
  } finally {
    try{usageObserver?.(usage,{ok:streamOk})}catch{/* 用量落盘不影响回复 */}
  }
}
