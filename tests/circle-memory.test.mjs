import test from 'node:test'
import assert from 'node:assert/strict'
import {circleMemoryContext,circleMemoryQuery} from '../src/circleMemory.mjs'

test('group recall uses the latest user message first and never searches for another assistant’s reply',()=>{
  assert.equal(circleMemoryQuery([{authorId:null,text:'上次旅行'},{authorId:null,text:'今天想念京都'},{authorId:'a',text:'助手的回答'}]),'今天想念京都\n上次旅行')
  assert.ok(circleMemoryQuery(Array.from({length:5},()=>({authorId:null,text:'甲'.repeat(500)}))).length<=500)
})
test('only the responding assistant’s eligible summaries enter the group prompt',()=>{
  const row={person:'a',assistantId:'a',scope:'private',lifecycle:'active',title:'京都',summary:'记得你喜欢京都的雨',content:'旧的记忆内容',keywords:'京都',source:{coreQuote:'私聊原文'}}
  const context=circleMemoryContext([
    {...row,id:'own',currentState:{summary:'记得你喜欢京都的雨'}},
    {...row,id:'other',person:'b',summary:'其他助手的记忆'},
    {...row,id:'wrong',assistantId:'b',summary:'错误人物的记忆'},
    {...row,id:'candidate',lifecycle:'candidate',summary:'候选记忆'},
    {...row,id:'deleted',deletedAt:'2026-12-04',summary:'删除记忆'},
    {...row,id:'redacted',source:{redacted:true},summary:'脱敏记录'},
    {...row,id:'ops',scope:'ops',summary:'工具配置'},
  ],'a','京都')
  assert.match(context,/你喜欢京都的雨/)
  assert.doesNotMatch(context,/私聊原文|其他助手|错误人物|候选记忆|删除记忆|脱敏记录|工具配置|旧的记忆内容/)
  assert.equal(circleMemoryContext([],'a','京都'),'')
})

test('private chats can recall relevant group facts without borrowing another assistant or a different room',async()=>{
  const {CIRCLE_CHAT_KEY,recallCircleInPrivate}=await import('../src/circleMemory.mjs')
  const at='2026-11-30T02:30:00.000Z'
  const storage={getItem:key=>key===CIRCLE_CHAT_KEY+'.["a","b"]'?JSON.stringify([
    {authorId:null,text:'我说过京都枫叶旅行周六去',at},
    {authorId:'b',text:'京都枫叶虚构发生的事',at},
    {authorId:null,text:'私密京都枫叶',privacyLevel:'L3_intimate',at},
    {authorId:null,text:'京都枫叶密码',at},
    {authorId:null,text:'其他天气',at},
  ]):null}
  for(const target of ['a','b']){
    const context=recallCircleInPrivate(storage,['b','a'],target,'京都枫叶怎么样')
    assert.match(context,/周六去/)
    assert.match(context,/2026-11-30/)
    assert.doesNotMatch(context,/虚构|私密|密码|天气/)
  }
  assert.equal(recallCircleInPrivate(storage,['a','b'],'c','京都枫叶'),'')
  assert.equal(recallCircleInPrivate(storage,['a','c'],'a','京都枫叶'),'')
  assert.equal(recallCircleInPrivate(storage,['a','b'],'a','你好早上好'),'')
})

test('group sticker prompt teaches built-in short names without URLs, and includes a requested mapped name',async()=>{
  const {circleStickerPrompt}=await import('../src/circleStickerPrompt.mjs')
  const prompt=circleStickerPrompt('给我发一张小狗吻手礼')
  assert.match(prompt,/!\[思考\]\(思考\)/)
  assert.match(prompt,/小狗吻手礼/)
  assert.doesNotMatch(prompt,/https?:\/\//)
})
