import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {buildCapabilities,CAPABILITIES_TOOL} from '../src/capabilities.mjs'
import {createChatToolMountPlan} from '../src/chatToolMountPlan.mjs'

test('能力清单覆盖工具/工作流/联网/记忆/查岗，按真实挂载标注',()=>{
  const result=buildCapabilities({toolNames:['web_search','life_workflow_create','search_history'],mcpServices:['论坛','论坛','Notion']})
  const ids=result.categories.map(row=>row.id)
  for(const id of ['web','memory','workflow','followup','lock','worldbook','voice-image','theme-widget','files','explore'])
    assert(ids.includes(id),'缺类别 '+id)
  const web=result.categories.find(row=>row.id==='web')
  assert.equal(web.tools.find(t=>t.name==='web_search').available,true)
  assert.equal(web.tools.find(t=>t.name==='open_web_page').available,false)
  const lock=result.categories.find(row=>row.id==='lock')
  assert(lock.tools.every(t=>!t.available),'没授权时查岗工具应标注未挂载')
  assert.deepEqual(result.mcpServices,['论坛','Notion'])
  for(const row of result.categories)assert(row.tryIt,'每类都要有自己能试的入口：'+row.id)
})

test('可按类别只看一类',()=>{
  const result=buildCapabilities({toolNames:[],category:'workflow'})
  assert.equal(result.categories.length,1)
  assert.match(result.categories[0].what,/晚安查岗/)
})

test('能力清单工具常驻挂载，提示词让助手自己探索',()=>{
  const def=name=>({type:'function',function:{name,description:name,parameters:{type:'object'}}})
  const plan=createChatToolMountPlan(['web_search',CAPABILITIES_TOOL].map(def),{text:'晚安'})
  assert(plan.schemas().some(tool=>tool.function.name===CAPABILITIES_TOOL))
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/探索栖间：你有 qijian_capabilities 能力清单工具/)
  assert.match(app,/本轮提供 qijian_capabilities 时，可以调它查看能力清单/)
  assert.match(app,/buildCapabilities\(\{toolNames:eligibleTools/)
  assert.match(app,/buildCapabilities\(\{toolNames:tools\.map/)
})
