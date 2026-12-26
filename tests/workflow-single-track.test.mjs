import test from 'node:test'
import assert from 'node:assert/strict'
import {localHandle} from '../src/localBackend.mjs'
import {createLifeWorkflow,listLifeWorkflows} from '../src/autonomyLife.mjs'

test('自主生活只有工作流一条轨：旧工具/旧接口整删，旧数据惰性',async()=>{
  const person='assistant-yanweixi'
  const retired='ai-home.local.tasks'
  const original=JSON.stringify([{id:'old',person,status:'scheduled',run_at:'2020-01-01',prompt:'旧数据绝不投递'}])
  const data=new Map([[retired,original]])
  const storage={getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,String(value))}
  const before=globalThis.localStorage
  globalThis.localStorage=storage
  try{
    const old=await localHandle('/api/tasks/run',{method:'POST',body:'{}'})
    assert.equal(old.status,410)
    const legacyWake=await localHandle('/api/proactive',{method:'POST',body:JSON.stringify({person,action:'wake',automatic:true})})
    assert.notEqual(legacyWake.status,200,'旧 proactive 接口已整删')
    const legacyPlan=await localHandle('/api/proactive/plan',{method:'POST',body:JSON.stringify({person,note:'x'})})
    assert.notEqual(legacyPlan.status,200)
    assert.equal(data.get(retired),original)
    assert.deepEqual((await (await localHandle('/api/inbox')).json()).messages,[])
    const w=createLifeWorkflow(person,{name:'当前提醒',trigger:{type:'interval',intervalMinutes:60}},Date.now(),storage)
    assert.ok(w)
    assert.equal(listLifeWorkflows(person,storage)[0].id,w.id)
    assert.equal(data.get(retired),original)
  }finally {
    if(before===undefined)delete globalThis.localStorage
    else globalThis.localStorage=before
  }
})
