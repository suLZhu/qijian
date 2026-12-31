import {centralSet} from './centralWriteGate.mjs'
export const PUBLIC_CALENDAR_KEY='ai-home.companionCircle.todos.v1'
export const PUBLIC_CALENDAR_EVENT='qijian:public-calendar-updated'
const isRow=x=>x&&typeof x.id==='string'&&typeof x.text==='string'&&typeof x.done==='boolean'
const publicRow=x=>isRow(x)&&x.id.length<=200&&x.text.length<=120&&Object.keys(x).every(k=>['id','day','text','done'].includes(k))
const validDay=d=>typeof d==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(d)&&Number.isFinite(Date.parse(d))&&new Date(d).toISOString().slice(0,10)===d
function rawRows(storage){
  const raw=storage.getItem(PUBLIC_CALENDAR_KEY)
  const rows=raw===null?[]:JSON.parse(raw)
  if(!Array.isArray(rows))throw Error('小日历存档异常，保留原文，请恢复备份')
  return rows
}
export function readCalendarRows(storage=globalThis.localStorage){
  return rawRows(storage).filter(isRow)
}
export function readPublicCalendar(storage=globalThis.localStorage){
  return readCalendarRows(storage).filter(x=>publicRow(x)&&validDay(x.day))
}
// 页面和工具用同一键、同一写闸、同一刷新事件。非公开/未知历史行原样保留。
export function updatePublicCalendar(transform,storage=globalThis.localStorage){
  const rows=rawRows(storage),next=transform(rows.filter(x=>publicRow(x)&&validDay(x.day)))
  if(!Array.isArray(next)||!next.every(x=>publicRow(x)&&validDay(x.day))||new Set(next.map(x=>x.id)).size!==next.length)
    throw Error('小日历数据异常，未保存')
  const preserved=rows.filter(x=>!publicRow(x)||!validDay(x.day))
  if(preserved.some(x=>x?.id&&next.some(y=>y.id===x.id)))throw Error('待办 ID 冲突，未保存')
  const text=JSON.stringify([...preserved,...next])
  if(!centralSet(storage,PUBLIC_CALENDAR_KEY,text)||storage.getItem(PUBLIC_CALENDAR_KEY)!==text)throw Error('待办回读校验失败，不能确认已保存')
  try{globalThis.dispatchEvent(new CustomEvent(PUBLIC_CALENDAR_EVENT))}catch{}
  return next
}
export function publicCalendarToolSchema(){
  return {type:'function',function:{name:'public_calendar',description:'操作小手机公共客厅的小日历待办（与用户看到的是同一份）。list 查看公开待办，可传 day=YYYY-MM-DD，不填则分页；add 新增（day,text 必填），set_done 按 id 勾选/取消（done 必填），delete 按 id 删除。日期只接受明确的年月日；没有私人日程或外部日历权限，不会自动定闹钟。只在成功回执后说已保存。',parameters:{type:'object',properties:{operation:{type:'string',enum:['list','add','set_done','delete']},day:{type:'string'},text:{type:'string',maxLength:120},id:{type:'string'},done:{type:'boolean'},offset:{type:'integer',minimum:0}},required:['operation'],additionalProperties:false}}}
}
export function runPublicCalendarTool(args,storage=globalThis.localStorage){
  if(args.operation==='list'){
    if(args.day!==undefined&&!validDay(args.day))throw Error('日期需为 YYYY-MM-DD')
    const rows=readPublicCalendar(storage).filter(x=>!args.day||x.day===args.day).sort((a,b)=>a.day.localeCompare(b.day))
    const offset=Math.max(0,Math.floor(Number(args.offset)||0))
    const result={ok:true,total:rows.length,rows:[],nextOffset:null}
    for(const {id,day,text,done} of rows.slice(offset,offset+30)){
      if(JSON.stringify({...result,rows:[...result.rows,{id,day,text,done}],nextOffset:offset+result.rows.length+1}).length>3800)break
      result.rows.push({id,day,text,done})
    }
    result.nextOffset=offset+result.rows.length<rows.length?offset+result.rows.length:null
    return result
  }
  if(args.operation==='add'){
    const text=typeof args.text==='string'?args.text.trim():''
    if(!validDay(args.day)||!text||text.length>120)throw Error('待办需要明确日期和 1–120 字内容')
    const row={id:globalThis.crypto.randomUUID(),day:args.day,text,done:false}
    let saved=row
    updatePublicCalendar(old=>{const existing=old.find(x=>x.day===row.day&&x.text===row.text&&!x.done);if(existing){saved=existing;return old}return [...old,row]},storage)
    return {ok:true,row:{id:saved.id,day:saved.day,text:saved.text,done:saved.done},existing:saved!==row}
  }
  if(!['set_done','delete'].includes(args.operation))throw Error('未知日历操作')
  if(args.operation==='set_done'&&typeof args.done!=='boolean')throw Error('需要明确 done')
  let saved
  updatePublicCalendar(old=>{
    const row=old.find(x=>x.id===args.id)
    if(!row)throw Error('找不到公开待办，未更改')
    if(args.operation==='delete'){saved=row;return old.filter(x=>x.id!==row.id)}
    saved={...row,done:args.done};return old.map(x=>x.id===row.id?saved:x)
  },storage)
  return {ok:true,id:saved.id,...(args.operation==='delete'?{deleted:true}:{done:saved.done})}
}
