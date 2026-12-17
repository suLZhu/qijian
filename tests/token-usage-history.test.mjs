import {test} from 'node:test'
import assert from 'node:assert/strict'
import {estimateToolFollowup,estimateTokenText} from '../src/chatTurnTokens.ts'
import {collectTokenUsage,estimatedPartsTotal,RECENT_TOKEN_LIMIT,tokenUsageParts} from '../src/tokenUsageHistory.ts'

const parts={system:383,world:181,memory:151,injection:0,history:1202,tools:2808,user:5}
const old=(i,id=String(i))=>({id,role:'assistant',at:new Date(Date.UTC(2026,11,3,13,i)).toISOString(),usage:{promptTokens:i,completionTokens:2}})
test('recent is a read-only view of history; filters background tasks and dedupes within a conversation only',()=>{
 const entries=[{assistantId:'a',conversationId:'c',messages:Array.from({length:15},(_,i)=>old(i))},
   {assistantId:'b',conversationId:'c',messages:[old(1),{...old(40),taskRunId:'task'}]}]
 const records=collectTokenUsage([...entries,entries[0]])
 assert.equal(records.length,16)
 assert.equal(records.slice(0,RECENT_TOKEN_LIMIT).length,5)
 assert.equal(records.at(0).total,16)
 assert.equal(records.at(-1).total,2)
 assert.equal(entries[0].messages.length,15)
})
test('modern partial token totals stay unknown, legacy totals and unknown parts remain distinct',()=>{
 const a={...old(1),turnTokens:{...parts,component:0,toolTraffic:30},reportedTurnTokens:{promptTokens:1}}
 const records=collectTokenUsage([{assistantId:'a',conversationId:'c',messages:[a,old(0)]}])
 assert.equal(records[0].total,undefined)
 assert.equal(records[1].total,2)
 assert.deepEqual(tokenUsageParts(records[0].parts).map(r=>r.label),
  ['创建组件','世界书','提示词','操作工具','历史对话（估算）','记忆与环境（估算）','本轮输入（估算）'])
 assert.deepEqual(tokenUsageParts(records[0].parts).map(r=>r.value),[0,181,383,2838,1202,151,5])
 assert.equal(records[0].estimatedPromptTokens,0+181+383+2838+1202+151+5)
 assert.equal(estimatedPartsTotal({...parts,component:0,toolTraffic:30}),4760)
 assert.deepEqual(tokenUsageParts(records[1].parts).map(r=>r.value),Array(7).fill(undefined))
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

test('cached/reasoning unknown stays undefined, reported zero and legacy positives survive',()=>{
 const modern=(id,reported,usage={})=>({id,role:'assistant',content:'答',at:'2026-12-17T10:00:00Z',
  turnTokens:{...parts,component:0},reportedTurnTokens:reported,usage:{model:'m',...usage}})
 const records=collectTokenUsage([{assistantId:'a',conversationId:'c',messages:[
  modern('unknown',{promptTokens:6142,completionTokens:100},{cachedTokens:0}),
  modern('hit',{promptTokens:6142,completionTokens:100,cachedTokens:5420,reasoningTokens:88}),
  modern('legacy',{promptTokens:100,completionTokens:10},{cachedTokens:40,reasoningTokens:7}),
  modern('zero',{promptTokens:100,completionTokens:10,cachedTokens:0}),
 ]}])
 const byId=Object.fromEntries(records.map(r=>[JSON.parse(r.key)[2],r]))
 assert.equal(byId.unknown.cachedTokens,undefined)
 assert.equal(byId.unknown.reasoningTokens,undefined)
 assert.equal(byId.hit.cachedTokens,5420)
 assert.equal(Math.round(byId.hit.cachedTokens/byId.hit.promptTokens*1000)/10,88.2)
 assert.equal(byId.hit.reasoningTokens,88)
 assert.equal(byId.legacy.cachedTokens,40)
 assert.equal(byId.legacy.reasoningTokens,7)
 assert.equal(byId.zero.cachedTokens,0)
})
import {mergeStreamUsageSnapshot,summarizeUsageRounds} from '../src/streamTokenUsage.mjs'
test('usage field aliases: cache hit and reasoning across providers',()=>{
 const deepseek={};mergeStreamUsageSnapshot(deepseek,{prompt_tokens:1000,completion_tokens:50,prompt_cache_hit_tokens:800,completion_tokens_details:{reasoning_tokens:30}})
 const anthropic={};mergeStreamUsageSnapshot(anthropic,{input_tokens:500,output_tokens:20,cache_read_input_tokens:400})
 const openai={};mergeStreamUsageSnapshot(openai,{prompt_tokens:2000,completion_tokens:80,prompt_tokens_details:{cached_tokens:1500},output_tokens_details:{reasoning_tokens:44}})
 assert.deepEqual(summarizeUsageRounds([deepseek,anthropic,openai]),
  {promptTokens:3500,completionTokens:150,cachedTokens:2700,cacheReadTokens:400,reasoningTokens:74})
})
