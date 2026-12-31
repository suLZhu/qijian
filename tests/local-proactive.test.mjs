import test from 'node:test'
import assert from 'node:assert/strict'
import { localHandle } from '../src/localBackend.mjs'
import { registerLocalAgentExecutor } from '../src/localAgentRuns.mjs'
import { migrateLegacyPlanNote, readPlanNote, writePlanNote } from '../src/autonomyLife.mjs'

const values = new Map()
globalThis.localStorage = { getItem:k=>values.get(k)??null, setItem:(k,v)=>values.set(k,String(v)) }
const req = async (path, body) => { const res = await localHandle(path, body ? { method:'POST',body:JSON.stringify(body) } : {}); return { status:res.status, ...(await res.json()) } }
function setup() {
  values.clear()
  values.set('ai-home.local.state', JSON.stringify({ timeZone:'Asia/Shanghai', conversations:{ a:[{id:'c',messages:[]}] } }))
  values.set('ai-home.activeConversationIds', JSON.stringify({a:'c'}))
  values.set('ai-home.local.proactive', JSON.stringify({a:{ person:'a',enabled:1,allow_chat:1,plan_note:'下次关心近况' }}))
}

test('本地 proactive 整删：旧接口全 404，不再唤醒不投递', async () => {
  setup()
  let calls=0
  const unregister = registerLocalAgentExecutor(async()=>{calls++;return {answer:'hello'}})
  try {
    for (const [path,body] of [
      ['/api/proactive',{person:'a',action:'wake'}],
      ['/api/proactive',{person:'a',action:'wake',automatic:true}],
      ['/api/proactive',{person:'a',action:'configure',enabled:true}],
      ['/api/proactive/plan',{person:'a',note:'x'}],
    ]) assert.equal((await req(path,body)).status,404,path)
    assert.equal((await req('/api/proactive?person=a')).status,404)
    assert.equal(calls,0)
    assert.equal((await req('/api/inbox')).messages.length,0)
  } finally { unregister() }
})

test('普通 Agent API 不能冒用内部自主来源（proactive 来源已删）', async () => {
  setup()
  const unregister=registerLocalAgentExecutor(async()=>({answer:'hello'}))
  try {
    const result=await req('/api/agent/runs',{person:'a',prompt:'test',source:'proactive',internal:true})
    assert.equal(result.status,400)
    assert.match(result.error,/来源/)
  } finally { unregister() }
})

test('旧 plan_note 一次性迁入 life.planNote，幂等不覆盖新便签', () => {
  setup()
  assert.equal(migrateLegacyPlanNote('a',globalThis.localStorage).text,'下次关心近况')
  writePlanNote('a','新计划',Date.now(),globalThis.localStorage)
  assert.equal(migrateLegacyPlanNote('a',globalThis.localStorage).text,'新计划','已有便签不被旧数据覆盖')
  assert.equal(readPlanNote('a',globalThis.localStorage).text,'新计划')
})
