import test from 'node:test'
import assert from 'node:assert/strict'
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
