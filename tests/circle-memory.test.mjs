import test from 'node:test'
import assert from 'node:assert/strict'
import {circleMemoryContext,circleMemoryQuery} from '../src/circleMemory.mjs'

test('group recall uses the latest user message first and never searches for another assistant’s reply',()=>{
  assert.equal(circleMemoryQuery([{authorId:null,text:'上次旅行'},{authorId:null,text:'今天想念京都'},{authorId:'a',text:'助手的回答'}]),'今天想念京都\n上次旅行')
  assert.ok(circleMemoryQuery(Array.from({length:5},()=>({authorId:null,text:'甲'.repeat(500)}))).length<=500)
})
test('私聊群聊相通：两位成员的普通记忆摘要都进群聊，私密等级仍不进',()=>{
  const row={person:'a',assistantId:'a',scope:'private',lifecycle:'active',title:'京都',summary:'记得你喜欢京都的雨',content:'旧的记忆内容',keywords:'京都',source:{coreQuote:'私聊原文'}}
  const context=circleMemoryContext([
    {...row,id:'own',currentState:{summary:'记得你喜欢京都的雨'}},
    {...row,id:'other',person:'b',assistantId:'b',summary:'另一位成员私聊沉淀的京都记忆'},
    {...row,id:'wrong',assistantId:'b',summary:'错误人物的记忆'},
    {...row,id:'intimate',privacyLevel:'L3_intimate',summary:'私密等级京都记忆'},
    {...row,id:'candidate',lifecycle:'candidate',summary:'候选记忆'},
    {...row,id:'deleted',deletedAt:'2026-12-04',summary:'删除记忆'},
    {...row,id:'redacted',source:{redacted:true},summary:'脱敏记录'},
    {...row,id:'ops',scope:'ops',summary:'工具配置'},
  ],'a','京都',{members:['a','b']})
  assert.match(context,/你喜欢京都的雨/)
  assert.match(context,/另一位成员私聊沉淀的京都记忆/)
  assert.doesNotMatch(context,/私聊原文|错误人物|私密等级|候选记忆|删除记忆|脱敏记录|工具配置|旧的记忆内容/)
  assert.equal(circleMemoryContext([],'a','京都'),'')
})
