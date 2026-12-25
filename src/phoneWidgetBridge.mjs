const CHANNEL='qijian-sandbox-v2'
const FORBIDDEN=new Set(['__proto__','constructor','prototype'])
const ACTION=/^[\p{L}\p{N}_:-]{1,48}$/u
const KEY=/^[A-Za-z0-9_-]{1,40}$/

export function normalizeWidgetState(input){
  let nodes=0
  function walk(value,depth){
    if(++nodes>384||depth>5)throw Error('互动数据过大')
    if(value===null||typeof value==='boolean')return value
    if(typeof value==='number'&&Number.isFinite(value))return value
    if(typeof value==='string'&&value.length<=800)return value
    if(Array.isArray(value)&&value.length<=225)return value.map(child=>walk(child,depth+1))
    if(!value||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))throw Error('互动数据格式无效')
    const fields=Object.entries(value)
    if(fields.length>40||fields.some(([key])=>!ACTION.test(key)||FORBIDDEN.has(key)))throw Error('互动数据字段无效')
    return Object.fromEntries(fields.map(([key,child])=>[key,walk(child,depth+1)]))
  }
  const state=walk(input===undefined?null:input,0)
  if(JSON.stringify(state).length>4096)throw Error('互动数据过长')
  return state
}

export function parseWidgetRealtimeMessage(event,source,token){
  const data=event?.data
  if(!source||event.source!==source||event.origin!=='null'||data?.channel!==CHANNEL||data.token!==token||
    data.kind!=='realtime'||!['user_action','game_finished'].includes(data.event)||typeof data.action!=='string'||!ACTION.test(data.action)||
    !Number.isSafeInteger(data.id)||data.id<1||!Number.isSafeInteger(data.clickId)||data.clickId<1)return null
  try{return {kind:data.event,id:data.id,clickId:data.clickId,action:data.action,state:normalizeWidgetState(data.state)}}catch{return null}
}

function commentOf(value){
  return typeof value==='string'?value.trim().replace(/\s+/gu,' ').slice(0,120):''
}
export function normalizeWidgetCommand(raw,game){
  if(!raw||typeof raw!=='object'||Array.isArray(raw))return null
  if(game==='gomoku'){
    if(raw.type==='gomoku_comment'){
      const comment=commentOf(raw.comment)
      return comment?{type:'gomoku_comment',comment}:null
    }
    if(raw.type!=='gomoku_move'||!Number.isInteger(raw.row)||raw.row<1||raw.row>15||
      !Number.isInteger(raw.column)||raw.column<1||raw.column>15)return null
    return {type:'gomoku_move',row:raw.row,column:raw.column,comment:commentOf(raw.comment)||undefined}
  }
  if(game!=='custom'||raw.type!=='widget_update'||typeof raw.key!=='string'||!KEY.test(raw.key)||FORBIDDEN.has(raw.key)||
    typeof raw.value!=='string'||raw.value.length>800)return null
  return {type:'widget_update',key:raw.key,value:raw.value}
}

const roundJobs=new Map()
// Both chat and desktop can render one persisted board. One owner runs each
// operation while all views remain ordinary storage subscribers.
export function runWidgetJob(key,callback){
  if(roundJobs.has(key))return roundJobs.get(key)
  const job=Promise.resolve().then(callback).finally(()=>{if(roundJobs.get(key)===job)roundJobs.delete(key)})
  roundJobs.set(key,job)
  return job
}
