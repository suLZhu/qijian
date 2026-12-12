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
