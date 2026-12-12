import test from 'node:test'
import assert from 'node:assert/strict'
import {miniChatSnapshot} from '../src/miniChat.mjs'

test('desktop mini chat is a bounded visual projection, not a transcript or tools export',()=>{
  const initial=Array.from({length:41},(_,n)=>({role:'assistant',content:'message-'+n,reasoning:'not for overlay',toolRunId:'secret metadata'}))
  const rows=miniChatSnapshot({messages:[...initial,
    {role:'user',content:'secret',privacyLevel:'L3_intimate'},
    {role:'assistant',content:'not real',nonFactual:true},
    {role:'assistant',content:'automated',taskRunId:'internal'},
    {role:'system',content:'system prompt'},
    {role:'user',content:'',attachments:[{dataUrl:'hidden attachment'}]},
    {role:'assistant',content:'hi ![贴纸](https://internal.example/image.png)<tool_calls>hidden tool data</tool_calls>'},
    {role:'user',content:'z'.repeat(1700)},
  ]})
  assert.equal(rows.length,16)
  assert.equal(rows.at(-1).text.length,1600)
  assert.deepEqual(rows.slice(-3,-1),[{role:'user',text:'[附件]'},{role:'assistant',text:'hi [图片]'}])
  assert(!/secret|not for overlay|automated|message-0|system prompt|hidden/.test(JSON.stringify(rows)))
})

test('desktop mini chat rejects missing, archived and protected conversations',()=>{
  assert.equal(miniChatSnapshot(),null)
  assert.equal(miniChatSnapshot({archived:true,messages:[]}),null)
  assert.equal(miniChatSnapshot({privacyLevel:'L3_intimate',messages:[]}),null)
  assert.deepEqual(miniChatSnapshot({messages:[]}),[])
})
