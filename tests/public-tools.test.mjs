import {test} from 'node:test'
import assert from 'node:assert/strict'
import {publicCalendarToolSchema,readPublicCalendar,runPublicCalendarTool,updatePublicCalendar,PUBLIC_CALENDAR_KEY} from '../src/publicCalendar.mjs'
import {builtinGameToolSchemas,runBuiltinGameTool} from '../src/builtinGameTools.mjs'
import {createChatToolMountPlan} from '../src/chatToolMountPlan.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {readQuestionsState,submitQuestionsHuman} from '../src/questionsGame.mjs'
const store=()=>{let m=new Map;return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}}
const A='a',B='b',assistants=[{id:A},{id:B}],day='2026-12-27'
test('public calendar mutations and UI use one key; preserve scoped/unknown rows',()=>{
 const s=store(),privateRow={id:'private',assistantId:B,day,text:'secret',done:false}
 s.setItem(PUBLIC_CALENDAR_KEY,JSON.stringify([privateRow,{legacy:true}]))
 const add=runPublicCalendarTool({operation:'add',day,text:'约定'},s)
 assert.equal(readPublicCalendar(s)[0].id,add.row.id)
 assert.equal(runPublicCalendarTool({operation:'add',day,text:'约定'},s).existing,true)
 updatePublicCalendar(rows=>rows.map(x=>({...x,done:true})),s)
 const found=runPublicCalendarTool({operation:'list',day},s)
 assert.equal(found.rows.length,1);assert.equal(found.rows[0].done,true)
 assert.throws(()=>runPublicCalendarTool({operation:'delete',id:'private'},s),/找不到公开待办/)
 assert.throws(()=>runPublicCalendarTool({operation:'add',day:'2026-02-30',text:'错误'},s),/日期/)
 runPublicCalendarTool({operation:'delete',id:add.row.id},s)
 assert.deepEqual(JSON.parse(s.getItem(PUBLIC_CALENDAR_KEY)),[privateRow,{legacy:true}])
})
test('calendar corruption and failed storage never report success',()=>{
 const s=store();s.setItem(PUBLIC_CALENDAR_KEY,'{oops')
 assert.throws(()=>runPublicCalendarTool({operation:'add',day,text:'不可保存'},s))
 assert.equal(s.getItem(PUBLIC_CALENDAR_KEY),'{oops')
 s.setItem(PUBLIC_CALENDAR_KEY,'[]');s.setItem=()=>{throw Error('quota')}
 assert.throws(()=>runPublicCalendarTool({operation:'add',day,text:'不可保存'},s),/quota/)
})
test('natural game names, public calendar intent mount; group advertises real tools',()=>{
 const schemas=[...builtinGameToolSchemas(),publicCalendarToolSchema()]
 for(const text of ['我们玩童话旅行吧','我们一起默契五十问','我们去零食铺','问答存档状态','问答进度']){
  assert(createChatToolMountPlan(schemas,{text}).selectedIds().includes('builtin_game_start'))
 }
 assert(createChatToolMountPlan(schemas,{text:'看看日历待办'}).selectedIds().includes('public_calendar'))
 const caps=buildCapabilities({toolNames:['sugar_jar','builtin_game_start','builtin_game_status','public_calendar'],scene:'group'})
 assert(!caps.intro.includes('糖罐代码收藏'))
 assert(caps.categories.some(x=>x.id==='calendar'&&x.tools[0].available))
})
test('game trio creation, status scope, no sealed answers or replacement',()=>{
 const storage=store(),run=(name,args,target=A)=>runBuiltinGameTool(name,args,{target,assistants,storage,now:100000})
 const trip=run('builtin_game_start',{kind:'travel',mode:'trio'})
 assert.deepEqual(trip.players,[A,B]);assert(trip.sessionId)
 assert.throws(()=>run('builtin_game_start',{kind:'travel'}),/先结束/)
 const questions=run('builtin_game_start',{kind:'questions',question:'你好吗'})
 submitQuestionsHuman(questions.sessionId,0,{text:'SEALED'},storage,100001)
 assert.equal(readQuestionsState(storage).sessions[0].rounds[0].human.text,'SEALED')
 const own=run('builtin_game_status',{kind:'questions'})
 assert.equal(own.games[0].sessions[0].userSubmitted,true);assert(!JSON.stringify(own).includes('SEALED'))
 assert.deepEqual(run('builtin_game_status',{kind:'questions'},B).games[0].sessions,[])
 assert.throws(()=>run('builtin_game_start',{kind:'questions',mode:'trio',question:'覆盖'}),/未结束/)
 assert.deepEqual(runBuiltinGameTool('builtin_game_status',{kind:'questions'},{target:A,assistants,storage,scene:'group'}).games[0].sessions,[])
 const other=run('builtin_game_start',{kind:'questions',question:'乙的题'},B)
 assert(other.sessionId!==questions.sessionId)
 const snack=run('builtin_game_start',{kind:'snacks',mode:'trio',flavor:'mint'})
 assert.deepEqual(snack.players,[A,B]);assert(snack.sessionId)
})

test('public calendar and game status pages fit the full group JSON cap',()=>{
 const storage=store()
 storage.setItem(PUBLIC_CALENDAR_KEY,JSON.stringify(Array.from({length:80},(_,i)=>({id:'id'+i,day,text:'一'.repeat(120),done:false}))))
 const page=runPublicCalendarTool({operation:'list'},storage)
 assert(JSON.stringify(page).length<=3800);assert.equal(page.nextOffset,page.rows.length)
 assert.equal(runPublicCalendarTool({operation:'list',offset:page.nextOffset},storage).rows[0].id,'id'+page.rows.length)
 const scoped={id:'scope',visibility:'private',day,text:'will not leak',done:false}
 storage.setItem(PUBLIC_CALENDAR_KEY,JSON.stringify([scoped]))
 assert.deepEqual(readPublicCalendar(storage),[])
 const silent=store();silent.setItem=()=>{}
 assert.throws(()=>runPublicCalendarTool({operation:'add',day,text:'未落盘'},silent),/回读/)
})

test('all three game start receipts require the real shared store to save',()=>{
 for(const kind of ['travel','questions','snacks']){
  const storage=store();storage.setItem=()=>{}
  assert.throws(()=>runBuiltinGameTool('builtin_game_start',{kind},{target:A,assistants,storage,now:100000}),/回读校验失败/,kind)
 }
})
