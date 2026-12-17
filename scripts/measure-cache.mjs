// 缓存/上下文实测（夹具，可复现）：同一窗口连续两轮，改造前 vs 改造后。
// 运行：node scripts/measure-cache.mjs
// 前提（顾惟确认）：世界书、提示词基本固定；动态的只有时间/天气/召回/触发条目。
// 改造前 = 200 版组装复刻：时间插在 system 后历史前、全部 system 被转换器
// 提升到 instructions 前部、触发世界书进 system、lean 滑动窗口每轮挪起点。
// 改造后 = 当前真实代码路径：assembleRequestMessages + injectTimeContext +
// toResponsesRequest / leanHistoryStart 分块窗口。
// token 估算与界面一致（UTF-8 字节/4）；命中 = 两轮共同前缀（上限估算，
// 真实供应商按块缓存、OpenAI 最小 1024 token 起，账单以真机 usage 为准）。
// 费用假设：输入 10 元/百万 token、缓存命中 1 元/百万（九折，量级示意）。
import {assembleRequestMessages,sortToolsStable,measureCacheRounds,partitionWorldEntries} from '../src/contextAssembly.mjs'
import {injectTimeContext,timeContextText,buildTimeContext} from '../src/timeContext.mjs'
import {toResponsesRequest} from '../src/server/subscriptionChat.mjs'
import {leanHistoryStart,planCompaction,conversationExcerpt,buildSummarySystemMessage} from '../src/contextCompression.mjs'

const fixedSystem=('你是晏未晞。请始终保持该角色身份。\n'+'角色设定与表达要求，固定不变。'.repeat(120)
+'\n\n'+'[常驻条目甲]\n'+'固定世界书内容甲。'.repeat(150)+'\n\n[常驻条目乙]\n'+'固定世界书内容乙。'.repeat(150))
const triggeredWorld='\n'+'触发条目内容，只在本轮提到桂花时出现。'.repeat(40)
const history=Array.from({length:40},(_,i)=>({role:i%2?'assistant':'user',
content:(i%2?'助手回复':'用户消息')+i+'：'+'日常对话内容，带一点细节和情绪。'.repeat(9)}))
const tools=sortToolsStable(Array.from({length:14},(_,i)=>({type:'function',function:{
name:'tool_'+String(i).padStart(2,'0'),description:'工具说明固定不变。'.repeat(20),
parameters:{type:'object',properties:{query:{type:'string',description:'参数说明。'.repeat(10)}},required:['query']}}})))
const t1=new Date('2026-12-17T05:00:00Z'),t2=new Date('2026-12-17T05:03:00Z')
const dyn1=['天气：晴 8°C',''+'召回内容甲。'.repeat(60)]
const dyn2=['天气：晴 9°C',''+'召回内容乙，完全不同。'.repeat(60)]
const user1={role:'user',content:'今天院子里的桂花开了吗？'},reply={role:'assistant',content:'开了，香得很。'.repeat(10)}
const user2={role:'user',content:'那晚上一起去看看。'}

// ── 改造前（200 版复刻）─────────────────────────────────────────────
function oldInjectTime(messages,now){
const list=messages.slice();let at=0
while(at<list.length&&list[at]?.role==='system')at++
return [...list.slice(0,at),{role:'system',content:timeContextText(buildTimeContext(now,'Asia/Shanghai'))},...list.slice(at)]
}
function oldResponses(messages){ // 旧转换器：全部 system 提升进 instructions
const systems=messages.filter(m=>m.role==='system').map(m=>m.content)
const input=messages.filter(m=>m.role!=='system').map(m=>({role:m.role,content:[{type:m.role==='assistant'?'output_text':'input_text',text:m.content}]}))
return {instructions:systems.join('\n\n'),input,tools}
}
const oldRound=(hist,dyn,user,now,triggered)=>oldResponses(oldInjectTime([
{role:'system',content:fixedSystem+(triggered?'\n\n'+triggeredWorld:'')},
...hist,...dyn.map(content=>({role:'system',content})),user],now))
// 按供应商 token 顺序序列化（instructions -> tools -> input），JSON 键序不代表前缀序。
const ordered=r=>({instructions:r.instructions,tools:r.tools,input:r.input})
const before=[oldRound(history,dyn1,user1,t1,true),
oldRound([...history,user1,reply],dyn2,user2,t2,false)].map(ordered)

// ── 改造后（当前真实路径）───────────────────────────────────────────
const newRound=(hist,dyn,user,now,triggered)=>toResponsesRequest({model:'gpt',tools,
messages:injectTimeContext(assembleRequestMessages({
system:fixedSystem,history:hist,
dynamicTail:[triggered?triggeredWorld:'',...dyn],user}),now,'Asia/Shanghai')})
const after=[newRound(history,dyn1,user1,t1,true),
newRound([...history,user1,reply],dyn2,user2,t2,false)].map(ordered)

// ── lean 窗口（默认模式）：滑动 vs 分块 ──────────────────────────────
const leanBefore=[0,1].map(k=>{
const hist=[...history,...(k?[user1,reply]:[])]
const start=Math.max(0,hist.length-12) // 旧版：最后 12 条，每轮起点挪 2
return {tools,messages:[{role:'system',content:fixedSystem},...hist.slice(start)]}
})
const leanAfter=[0,1].map(k=>{
const hist=[...history,...(k?[user1,reply]:[])]
return {tools,messages:[{role:'system',content:fixedSystem},...hist.slice(leanHistoryStart(hist))]}
})

// ── standard 压缩：摘要每轮重算 vs 分块滞后 ─────────────────────────
const stdRound=(k,chunked)=>{
const hist=[...history,...(k?[user1,reply]:[])]
const plan=chunked?planCompaction(hist):{needed:true,cut:hist.length-14}
const summary=buildSummarySystemMessage(conversationExcerpt(hist.slice(0,plan.cut)),plan.cut)
return {tools,messages:[{role:'system',content:fixedSystem},{role:'system',content:summary},...hist.slice(plan.cut)]}
}

function table(title,rounds){
const rows=measureCacheRounds(rounds)
console.log('\n'+title)
console.log('轮次 | 输入token | 缓存命中token | 命中率 | 估算费用(元)')
for(const r of rows)console.log(`${r.round} | ${r.inputTokens} | ${r.cachedTokens} | ${(r.hitRate*100).toFixed(1)}% | ${r.cost.toFixed(4)}`)
return rows
}
const b=table('Responses 路径（GPT 官方）改造前',before)
const a=table('Responses 路径（GPT 官方）改造后',after)
table('lean 默认窗口 改造前（滑动12条）',leanBefore)
table('lean 默认窗口 改造后（分块滞后）',leanAfter)
table('standard 压缩 改造前（摘要每轮重算）',[stdRound(0,false),stdRound(1,false)])
table('standard 压缩 改造后（分块滞后）',[stdRound(0,true),stdRound(1,true)])
console.log(`\n第二轮对比：命中 ${b[1].cachedTokens} -> ${a[1].cachedTokens} token，`
+`命中率 ${(b[1].hitRate*100).toFixed(1)}% -> ${(a[1].hitRate*100).toFixed(1)}%，`
+`费用 ${b[1].cost.toFixed(4)} -> ${a[1].cost.toFixed(4)} 元（假设输入10/缓存1 元每百万）`)
