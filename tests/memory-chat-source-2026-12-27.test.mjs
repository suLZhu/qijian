import test from 'node:test'
import assert from 'node:assert/strict'
import {createHistoryIndex,searchMemoryChat} from '../src/historyIndex.mjs'
import {blankMemoryState,appendRecord,correctRecord,cleanupRecord,runMemoryTool,supersedeRecord,MEMORY_TOOLS} from '../src/memoryCore.mjs'
const at='2026-12-26T07:00:00+08:00'
const msg=(id,content,extra={})=>({id,role:'user',content,at,...extra})
const conv=(messages,id='s')=>({id,title:'普通会话',messages})
const search=(index,rows,states,args)=>searchMemoryChat(index,rows,states,args,{now:Date.parse('2026-12-27T08:00:00+08:00'),timeZone:'Asia/Shanghai'})
test('memory_search uses same eight tools, existing memory and original anchor/paging work',()=>{
  assert.equal(MEMORY_TOOLS.length,8)
  const index=createHistoryIndex(),text='旧聊天背景。'.repeat(1500)+'尾部编号 48291735'
  const rows=[conv([msg('m',text),msg('near','编号 482917350'),msg('today','编号 48291735',{at:'2026-12-27T07:00:00+08:00'})])]
  const state=appendRecord(blankMemoryState(),{text:'尾部编号 48291735',anchor:{conversationId:'s',messageId:'m'}}).state
  const ctx={readHistory:args=>search(index,rows,[state],args)}
  const found=runMemoryTool(state,'memory_search',{query:'48291735'},ctx).result
  assert.equal(found[0].anchor.messageId,'m')
  const hits=runMemoryTool(state,'memory_search',{source:'chat',query:'昨天 48291735'},ctx).result.hits
  assert.deepEqual(hits.map(h=>h.id),['m'])
  assert.ok(hits[0].contentOffset>8000)
  const result=runMemoryTool(state,'memory_search',{source:'chat',conversationId:found[0].anchor.conversationId,messageId:'m',offset:hits[0].contentOffset},ctx).result
  assert.equal(result.ok,true);assert.match(result.rows[0].content,/48291735/)
  const head=runMemoryTool(state,'memory_search',{source:'chat',conversationId:'s',messageId:'m'},ctx).result.rows[0]
  assert.equal(head.nextOffset,1200)
  assert.equal(runMemoryTool(state,'memory_search',{source:'chat'},{}).result.ok,false)
  assert.equal(runMemoryTool(state,'memory_search',{},ctx).result.ok,false)
  assert.equal(runMemoryTool(state,'memory_search',{source:'memory',conversationId:'s',messageId:'m'},ctx).result.ok,false)
})
test('explicit reads recheck deletion, correction, pending, L3 and assistant scope even with warmed index',()=>{
  const index=createHistoryIndex()
  const base=blankMemoryState(),rows=[conv([msg('r','取消的旧计划'),msg('d','准备销毁的内容'),msg('l','私密锚点'),msg('p','私密消息',{privacyLevel:'L3_intimate'}),msg('f','未完成',{pending:true}),msg('normal','普通内容')])]
  let state=appendRecord(base,{text:'取消的旧计划',anchor:{conversationId:'s',messageId:'r'}}).state
  const id=state.records[0].id
  state=appendRecord(state,{text:'准备销毁的内容',anchor:{conversationId:'s',messageId:'d'}}).state
  const destroy=state.records.find(r=>r.anchor?.messageId==='d').id
  state=appendRecord(state,{text:'私密锚点',level:'L3',anchor:{conversationId:'s',messageId:'l'}}).state
  const read=(id,history=false,states=[state],conversations=rows)=>search(index,conversations,states,{conversationId:'s',messageId:id,history})
  assert.equal(read('r').ok,true)
  state=correctRecord(state,id,{reason:'错误'}).state
  assert.equal(read('r',true).ok,false)
  assert.equal(read('d').ok,true)
  state=cleanupRecord(state,destroy,{destroy:true}).state
  assert.equal(read('d',true).ok,false)
  for(const mid of ['l','p','f','unknown'])assert.equal(read(mid,true).ok,false,mid)
  assert.equal(read('normal').ok,true)
  assert.equal(read('normal',false,[state],[]).ok,false)
})
test('history=true only permits superseded original, never retracted or protected original',()=>{
  const index=createHistoryIndex(),rows=[conv([msg('old','旧色是紫'),msg('new','新色是蓝')])]
  let r=appendRecord(blankMemoryState(),{text:'旧色是紫',anchor:{conversationId:'s',messageId:'old'}})
  const state=supersedeRecord(r.state,r.record.id,{text:'新色是蓝',anchor:{conversationId:'s',messageId:'new'}}).state
  const args={conversationId:'s',messageId:'old'}
  assert.equal(search(index,rows,[state],args).ok,false)
  assert.equal(search(index,rows,[state],{...args,history:true}).ok,true)
  assert.equal(search(index,rows,[state],args).ok,false)
})
test('shared group receipt respects both assistants and JSON stays complete within group cap',()=>{
  const index=createHistoryIndex()
  const rows=[conv([msg('group','【群聊·用户】已撤回',{rawContent:'已撤回'}),msg('long','长聊天 '+('\u0001'.repeat(6000))+' 末尾')],'circle:g')]
  const a=blankMemoryState()
  let b=appendRecord(blankMemoryState(),{text:'已撤回',anchor:{conversationId:'circle:g',messageId:'group'}})
  b=correctRecord(b.state,b.record.id,{reason:'错误'}).state
  assert.equal(search(index,rows,[a,b],{conversationId:'circle:g',messageId:'group'}).ok,false)
  const result=search(index,rows,[a,b],{conversationId:'circle:g',messageId:'long'})
  assert.ok(JSON.stringify(result).length<=3900)
  assert.equal(result.rows[0].nextOffset,result.rows[0].content.length)
  const page=search(index,rows,[a,b],{conversationId:'circle:g',messageId:'long',offset:result.rows[0].nextOffset})
  assert.equal(page.rows[0].contentOffset,result.rows[0].nextOffset)
})
