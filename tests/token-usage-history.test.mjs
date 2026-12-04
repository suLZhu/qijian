import {test} from 'node:test'
import assert from 'node:assert/strict'
import {estimateToolFollowup,estimateTokenText} from '../src/chatTurnTokens.ts'
import {collectTokenUsage,RECENT_TOKEN_LIMIT,tokenUsageParts} from '../src/tokenUsageHistory.ts'

const parts={system:383,world:181,memory:151,injection:0,history:1202,tools:2808,user:5}
const old=(i,id=String(i))=>({id,role:'assistant',at:new Date(Date.UTC(2026,11,3,13,i)).toISOString(),usage:{promptTokens:i,completionTokens:2}})
test('recent is a read-only view of history; filters background tasks and dedupes within a conversation only',()=>{
 const entries=[{assistantId:'a',conversationId:'c',messages:Array.from({length:15},(_,i)=>old(i))},
   {assistantId:'b',conversationId:'c',messages:[old(1),{...old(40),taskRunId:'task'}]}]
 const records=collectTokenUsage([...entries,entries[0]])
 assert.equal(records.length,16)
 assert.equal(records.slice(0,RECENT_TOKEN_LIMIT).length,10)
 assert.equal(records.at(0).total,16)
 assert.equal(records.at(-1).total,2)
 assert.equal(entries[0].messages.length,15)
})
test('modern partial token totals stay unknown, legacy totals and unknown parts remain distinct',()=>{
 const a={...old(1),turnTokens:{...parts,component:0,toolTraffic:30},reportedTurnTokens:{promptTokens:1}}
 const records=collectTokenUsage([{assistantId:'a',conversationId:'c',messages:[a,old(0)]}])
 assert.equal(records[0].total,undefined)
 assert.equal(records[1].total,2)
 assert.deepEqual(tokenUsageParts(records[0].parts).map(r=>r.value),[0,181,383,2838])
 assert.deepEqual(tokenUsageParts(records[1].parts).map(r=>r.value),Array(4).fill(undefined))
 assert.equal(tokenUsageParts(parts)[0].value,undefined)
})
test('component generation and other tool traffic are separate actual request estimates',()=>{
 const a={id:'phone',function:{name:'phone_widget_mount',arguments:'{"title":"五子棋"}'}}
 const b={id:'mcp',function:{name:'mcp_lookup',arguments:'{"query":"seen"}'}}
 assert.deepEqual(estimateToolFollowup([{role:'assistant',tool_calls:[a,b]},{role:'tool',tool_call_id:a.id,content:'组件已创建'},{role:'tool',tool_call_id:b.id,content:'hit'}]),{
  component:estimateTokenText(JSON.stringify(a))+estimateTokenText('组件已创建'),
  toolTraffic:estimateTokenText(JSON.stringify(b))+estimateTokenText('hit'),
 })
})
