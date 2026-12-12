import test from 'node:test'
import assert from 'node:assert/strict'
import {workflowStepForReply,workflowChatHistory,workflowReplyText} from '../src/workflowChatReply.mjs'

const prompt='每两个小时要去找用户聊天，语气自然、亲昵'
test('assistant-created schedule instructions in legacy fixed steps become natural dialogue',()=>{
  const fixed={type:'fixed',id:'a',text:prompt,notify:true}
  assert.deepEqual(workflowStepForReply({createdBy:'assistant'},fixed),
    {type:'ai',id:'a',prompt,recent:true,context:true,notify:true})
  assert.equal(workflowStepForReply({},fixed),fixed)
  const literal={...fixed,text:'记得喝水哦'}
  assert.equal(workflowStepForReply({createdBy:'assistant'},literal),literal)
})
test('check-in grounds elapsed time only in actual user messages in the selected chat',()=>{
  const now=Date.parse('2026-12-10T12:00:00Z')
  const actual={role:'user',at:'2026-12-10T09:56:00Z',content:'说到雨刚停'}
  const result=workflowChatHistory([
    actual,
    {...actual,role:'assistant',at:'2026-12-10T11:50:00Z',content:'我听见了'},
    {...actual,at:'2026-12-10T11:58:00Z',privacyLevel:'L3_intimate',content:'私密'},
    {...actual,at:'2026-12-10T11:58:00Z',taskRunId:'task',content:prompt},
    {...actual,at:'2026-12-10T11:59:00Z',pending:true,content:'排队'},
  ],now)
  assert.match(result.timing,/2 小时 4 分钟/)
  assert.equal(result.transcript.length,2)
  assert.equal(workflowChatHistory([],now).timing,'')
})
test('publish only dialogue, never an echoed task, header, or made-up tool call',()=>{
  for(const raw of [prompt,'任务设定：'+prompt,'好的。'+prompt,'<tool_call>fake()</tool_call>','<think>draft</think>']){
    assert.equal(workflowReplyText(raw,prompt),'')
  }
  assert.equal(workflowReplyText('<think>draft</think>两个小时啦，在忙什么呀？',prompt),'两个小时啦，在忙什么呀？')
  assert.equal(workflowReplyText('晚安','晚安'),'晚安')
})

test('workflow conversation follows the latest human chat, not an archive, pending turn or automated output',async()=>{
  const {workflowConversation}=await import('../src/workflowChatReply.mjs')
  const at='2026-12-12T03:00:00Z',now=Date.parse('2026-12-12T04:00:00Z')
  const active={id:'a',messages:[{role:'user',at,nonFactual:true}]},recent={id:'b',messages:[{role:'user',at}]}
  const stale={id:'c',messages:[{role:'user',at:'2026-12-11T04:00:00Z'},{role:'assistant',at,taskRunId:'wf'}]}
  const hidden={id:'d',archived:true,messages:[{role:'user',at:'2026-12-12T03:30:00Z'}]}
  const pending={id:'e',messages:[{role:'user',at:'2026-12-12T03:35:00Z',pending:true}]}
  assert.equal(workflowConversation([active,stale,recent,hidden,pending],'a',now),recent)
  assert.equal(workflowConversation([active,hidden],'a',now),active)
  assert.equal(workflowConversation([hidden],'d',now),undefined)
})
