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
