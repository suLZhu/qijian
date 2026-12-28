import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {loadSkills,saveSkills,runSkillTool,SKILLS_KEY_PREFIX} from '../src/skills.mjs'
import {createLifeWorkflow,setLifeWorkflowPaused,listLifeWorkflows,claimLifeWorkflow,dueLifeWorkflows,listLifeExecutions,ONCE_WORKFLOW_GRACE_MS,followupCandidate,latestUnansweredFollowup,setFollowupPrefs} from '../src/autonomyLife.mjs'
import {configurePulse,incomingCallAllowed} from '../src/autonomyPulse.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {GMAIL_TOOL_NAMES} from '../src/gmailMcp.mjs'
import {NOTION_TOOL_NAMES} from '../src/notionMcp.mjs'
const store=()=>{const data=new Map();return {getItem:key=>data.get(key)??null,setItem:(key,v)=>data.set(key,v),removeItem:key=>data.delete(key)}}
const T=Date.parse('2026-12-28T10:00:00Z'), M=60000
test('旧 SKILL 的空 ID 与重复 ID 在读取时就有独立身份；单条修改、停用不污染旁边的技能',()=>{
  const s=store(), key=SKILLS_KEY_PREFIX+'a'
  const rows=[{name:'甲',instructions:'A'},{name:'乙',instructions:'B'},{id:'same',name:'丙',instructions:'C'},{id:'same',name:'丁',instructions:'D'}]
  s.setItem(key,JSON.stringify(rows))
  const original=loadSkills('a',s)
  assert.deepEqual(loadSkills('a',s),original)
  assert.equal(new Set(original.map(r=>r.id)).size,4)
  let next=runSkillTool('skill_update',{id:original[0].id,instructions:'changed'}, {skills:loadSkills('a',s)}).skills
  saveSkills('a',next,s)
  next=runSkillTool('skill_set_enabled',{name:'丁',enabled:false},{skills:loadSkills('a',s)}).skills
  saveSkills('a',next,s)
  const stored=loadSkills('a',s)
  assert.deepEqual(stored.map(r=>r.instructions),['changed','B','C','D'])
  assert.deepEqual(stored.map(r=>r.enabled),[true,true,true,false])
  assert.deepEqual(stored.map(r=>r.id),original.map(r=>r.id))
  assert.throws(()=>runSkillTool('skill_update',{name:'同名',instructions:'x'},{skills:[{name:'同名',instructions:'1'},{name:'同名',instructions:'2'}]}),/不唯一/)
})
test('暂停保护不被改名克隆绕过；默认模板的独立任务描述不误拦',()=>{
  const s=store(), input={name:'A',trigger:{type:'once'},nextWakeInMinutes:10,steps:[{kind:'free',text:'发同一条消息'}]}
  const w=createLifeWorkflow('a',input,T,s)
  setLifeWorkflowPaused('a',w.id,true,T+M,s)
  assert.equal(createLifeWorkflow('a',{...input,name:'B'},T+2*M,s),null)
  assert.ok(createLifeWorkflow('a',{...input,name:'B',steps:[{kind:'free',text:'独立任务'}]},T+2*M,s))
  const generic=createLifeWorkflow('a',{...input,name:'C',steps:undefined,description:'任务 C'},T,s)
  setLifeWorkflowPaused('a',generic.id,true,T+M,s)
  assert.ok(createLifeWorkflow('a',{...input,name:'D',steps:undefined,description:'任务 D'},T,s))
  assert.equal(createLifeWorkflow('a',{...input,name:'E',steps:undefined,description:'任务 C'},T,s),null)
})
test('一次性闹钟过期不补跑，直接认领也拦住，保留账本与手动恢复',()=>{
  const s=store(), w=createLifeWorkflow('a',{name:'旧任务',trigger:{type:'once'},nextWakeInMinutes:1},T,s)
  const due=w.nextWakeAt
  assert.equal(dueLifeWorkflows('a',due+M,s).length,1)
  assert.equal(claimLifeWorkflow('a',w.id,due+ONCE_WORKFLOW_GRACE_MS+1,s),null)
  assert.equal(listLifeWorkflows('a',s)[0].paused,true)
  assert.equal(listLifeExecutions('a',s).at(-1).status,'cancelled')
  assert.equal(dueLifeWorkflows('a',due+ONCE_WORKFLOW_GRACE_MS+2,s).length,0)
  setLifeWorkflowPaused('a',w.id,false,due+ONCE_WORKFLOW_GRACE_MS+M,s)
  assert.ok(listLifeWorkflows('a',s)[0].nextWakeAt>due+ONCE_WORKFLOW_GRACE_MS+M)
})
test('调用和来电只使用同一份 opt-in；关闭总开关不能绕过',()=>{
  const s=store()
  configurePulse('a',{enabled:true,allowCalls:true},s)
  assert.equal(incomingCallAllowed('a',s),true)
  configurePulse('a',{allowCalls:false},s);assert.equal(incomingCallAllowed('a',s),false)
  configurePulse('a',{allowCalls:true,enabled:false},s);assert.equal(incomingCallAllowed('a',s),false)
  const source=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  const alarm=source.slice(source.indexOf("}else if(call.function.name==='set_alarm')"),source.indexOf("}else if(call.function.name.startsWith('life_workflow_')"))
  assert.ok(alarm.indexOf('if(!gateNow.allowed)throw')<alarm.indexOf('createLifeWorkflow(target,alarmInput)'))
})
test('MCP 能力清单按授权真实 route/alias 报完整工具，不能借非 Gmail 同名工具冒充',()=>{
  const routes=new Map([
    ['mcp_abcd_gmail_get_draft',{provider:'gmail',name:'gmail.get_draft',connectionName:'邮箱'}],
    ['mcp_bcde_notion-move-pages_2',{provider:'notion',name:'notion-move-pages',connectionName:'笔记'}],
    ['mcp_then_gmail_update_label',{provider:'generic',name:'gmail.update_label',connectionName:'Other'}]
  ])
  const result=buildCapabilities({toolNames:[...routes.keys()],submittedNames:['mcp_abcd_gmail_get_draft'],mcpRoutes:routes})
  const gmail=result.categories.find(c=>c.id==='gmail').tools
  const notion=result.categories.find(c=>c.id==='notion').tools
  assert.equal(gmail.length,GMAIL_TOOL_NAMES.length);assert.equal(notion.length,NOTION_TOOL_NAMES.length)
  assert.equal(gmail.find(t=>t.name==='get_draft').mountedName,'mcp_abcd_gmail_get_draft')
  assert.equal(gmail.find(t=>t.name==='get_draft').submitted,true)
  assert.equal(gmail.find(t=>t.name==='update_label').available,false)
  assert.equal(notion.find(t=>t.name==='notion-move-pages').available,true)
  assert.equal(notion.find(t=>t.name==='notion-move-pages').submitted,false)
})
test('群聊/私聊同一追问候选算法：已跨面回复则生成前就无候选；只选最新未回',()=>{
  const s=store(), now=T+180*M
  const pm=followupCandidate('a',[{id:'p',at:new Date(T).toISOString(),role:'assistant',content:'吃饭了吗？'}],now,s)
  const group=followupCandidate('a',[{id:'g',at:new Date(T+M).toISOString(),role:'assistant',content:'车充电了吗？'}],now,s)
  assert.equal(latestUnansweredFollowup([pm,group],T-1).messageId,'g')
  assert.equal(latestUnansweredFollowup([pm,group],T+M+1),null)
  setFollowupPrefs('a',{maxTimes:0},s,{byUser:true})
  assert.equal(followupCandidate('a',[{id:'g',at:new Date(T).toISOString(),role:'assistant',content:'还在吗？'}],now,s),null)
})
