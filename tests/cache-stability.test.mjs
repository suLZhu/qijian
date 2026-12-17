// 缓存稳定性回归（201）：动态内容不进稳定前缀、窗口分块滞后、
// 转换器不提升尾部 system、用量缓存字段齐全。量测数字见 scripts/measure-cache.mjs。
import test from 'node:test'
import assert from 'node:assert/strict'
import {injectTimeContext} from '../src/timeContext.mjs'
import {assembleRequestMessages,partitionWorldEntries,measureCacheRounds,commonPrefixRatio} from '../src/contextAssembly.mjs'
import {toResponsesRequest,toAnthropicRequest,anthropicUsage} from '../src/server/subscriptionChat.mjs'
import {buildGeminiRequest} from '../src/providerProtocols.mjs'
import {leanHistoryStart,planCompaction} from '../src/contextCompression.mjs'
import {guardRequestBudget} from '../src/contextBudget.mjs'
import {mergeStreamUsageSnapshot,summarizeUsageRounds} from '../src/streamTokenUsage.mjs'
import {createChatToolMountPlan} from '../src/chatToolMountPlan.mjs'

const history=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',content:'历史'+i+' '+'内容'.repeat(60)}))
const system='固定系统与常驻世界书。'.repeat(200)

test('时间注入在动态尾部：历史整段保持共同前缀',()=>{
const r1=injectTimeContext(assembleRequestMessages({system,history,dynamicTail:['召回甲'],user:{role:'user',content:'第一问'}}),new Date('2026-12-17T05:00:00Z'),'Asia/Shanghai')
const r2=injectTimeContext(assembleRequestMessages({system,history:[...history,{role:'user',content:'第一问'},{role:'assistant',content:'第一答'}],dynamicTail:['召回乙'],user:{role:'user',content:'第二问'}}),new Date('2026-12-17T05:03:00Z'),'Asia/Shanghai')
const timeAt=r2.findIndex(m=>String(m.content).includes('\u3010\u5f53\u524d\u65f6\u95f4\u4e0a\u4e0b\u6587\u3011'))
assert.ok(timeAt>history.length,'时间应在历史之后')
assert.equal(r2[timeAt+1].content,'第二问')
const rows=measureCacheRounds([r1,r2])
assert.ok(rows[1].hitRate>0.85,'第二轮命中率应>85%，实际'+rows[1].hitRate)
})

test('Responses 转换：尾部 system 不进 instructions，缓存键透传',()=>{
const req=toResponsesRequest({model:'gpt',prompt_cache_key:'qijian-a-b',messages:[
{role:'system',content:'稳定前缀'},{role:'user',content:'旧问'},{role:'assistant',content:'旧答'},
{role:'system',content:'动态'},{role:'user',content:'新问'}]})
assert.equal(req.instructions,'稳定前缀')
assert.equal(req.prompt_cache_key,'qijian-a-b')
assert.deepEqual(req.input.map(m=>m.role),['user','assistant','system','user'])
})

test('Anthropic 转换：尾部 system 原位保留，system 与历史末尾双断点',()=>{
const req=toAnthropicRequest({model:'claude',messages:[
{role:'system',content:'稳定前缀'},{role:'user',content:'旧问'},{role:'assistant',content:'旧答'},
{role:'system',content:'动态召回'},{role:'user',content:'新问'}]})
assert.deepEqual(req.system,[{type:'text',text:'稳定前缀',cache_control:{type:'ephemeral'}}])
const flat=JSON.stringify(req.messages)
assert.ok(flat.indexOf('旧答')<flat.indexOf('动态召回')&&flat.indexOf('动态召回')<flat.indexOf('新问'))
const prev=req.messages[req.messages.length-2]
assert.equal(prev.content.at(-1).cache_control.type,'ephemeral')
})

test('Gemini 转换：尾部 system 不进 systemInstruction',()=>{
const req=buildGeminiRequest({model:'gemini',messages:[
{role:'system',content:'稳定前缀'},{role:'user',content:'旧问'},
{role:'system',content:'动态召回'},{role:'user',content:'新问'}]})
assert.deepEqual(req.systemInstruction.parts,[{text:'稳定前缀'}])
assert.match(JSON.stringify(req.contents),/动态召回/)
})

test('世界书分区：常驻进稳定集，触发进动态集，排序确定',()=>{
const entries=[
{id:'b',title:'乙',always:true,priority:0},{id:'a',title:'甲',always:true,priority:0},
{id:'c',title:'丙',always:false,priority:9},{id:'d',title:'丁',always:true,priority:5}]
const {stable,triggered}=partitionWorldEntries(entries)
assert.deepEqual(stable.map(e=>e.id),['d','a','b'])
assert.deepEqual(triggered.map(e=>e.id),['c'])
assert.deepEqual(partitionWorldEntries([...entries].reverse()).stable.map(e=>e.id),['d','a','b'])
})

test('lean 窗口分块滞后：连着两轮起点不动',()=>{
const h=Array.from({length:140},(_,i)=>({role:i%2?'assistant':'user',content:'内容'+i+' '+'字'.repeat(40)}))
const s1=leanHistoryStart(h),s2=leanHistoryStart([...h,{role:'user',content:'新问'},{role:'assistant',content:'新答'}])
assert.equal(s1%8,0)
assert.equal(s2,s1,'分块内起点应稳定')
})

test('standard 压缩分块滞后：cut 连着两轮不动，摘要可命中',()=>{
const h=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',content:'对话'+i+' '+'字'.repeat(80)}))
const p1=planCompaction(h),p2=planCompaction([...h,{role:'user',content:'新问'},{role:'assistant',content:'新答'}])
assert.equal(p1.needed,true)
assert.equal(p2.cut,p1.cut)
})

test('预算守卫先截动态尾部，不动开头稳定 system',()=>{
const messages=[{role:'system',content:'稳定'.repeat(5000)},
...history.slice(0,10),{role:'system',content:'召回'.repeat(20000)},{role:'user',content:'问题'}]
const out=guardRequestBudget(messages,20000)
assert.equal(out.messages[0].content,messages[0].content)
assert.ok(out.trimmed>0&&out.total<=20000+500)
})

test('用量缓存字段：DeepSeek prompt_cache_hit_tokens 与顶层 cached_tokens',()=>{
const round={}
mergeStreamUsageSnapshot(round,{prompt_tokens:1000,completion_tokens:10,prompt_cache_hit_tokens:800})
assert.equal(round.cachedTokens,800)
const round2={}
mergeStreamUsageSnapshot(round2,{prompt_tokens:1000,cached_tokens:700})
assert.equal(summarizeUsageRounds([round2]).cachedTokens,700)
})

test('Anthropic 用量分母含缓存读/写',()=>{
const u=anthropicUsage({input_tokens:100,cache_creation_input_tokens:200,cache_read_input_tokens:700,output_tokens:10})
assert.equal(u.prompt_tokens,1000)
assert.equal(u.cache_read_input_tokens,700)
})

test('工具计划暴露选中 id 供粘性持久化',()=>{
const tools=[{type:'function',function:{name:'web_search',description:'搜',parameters:{type:'object',properties:{}}}}]
const plan=createChatToolMountPlan(tools,{text:'帮我搜一下新闻'})
assert.ok(plan.selectedIds().includes('web_search'))
})

// CI 重跑标记：smoke ECONNREFUSED 抖动（201）。

// CI 重跑标记：circle-model-connect 工具气泡断言（202）。

// CI 重跑标记：smoke 15s 超时抖动确认（204）。
// CI 重跑标记：circle-model-connect 工具气泡断言抖动（204）。
