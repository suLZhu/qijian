import test from 'node:test'
import assert from 'node:assert/strict'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {circleMentionAt,circleReplyTargets} from '../src/circleReplyModes.mjs'

test('群聊点名按光标解析半角和全角，不把邮箱当成点名',()=>{
  assert.deepEqual(circleMentionAt('问一下＠言',5),{start:3,end:5,query:'言'})
  assert.equal(circleMentionAt('me@example',10),null)
  assert.equal(circleMentionAt('＠言朔 ',4),null)
  assert.deepEqual(circleReplyTargets([{id:'b',name:'言朔'}],'问一下@言朔 怎么样',{mode:'mention'}).targets.map(x=>x.id),['b'])
})
const fn=(id,name,args='{}')=>({id,type:'function',function:{name,arguments:args}})
const response=message=>Response.json({choices:[{message}]})
const tools=[{type:'function',function:{name:'bound_mcp',description:'test',parameters:{}}}]
test('群聊只执行当前助手已挂载的工具，保留调用结果且不重复执行',async()=>{
  const requests=[],runs=[]
  const final=await runCircleToolTurn({messages:[{role:'user',content:'帮我查'}],tools,roundLimit:2,
    request:async current=>{
      requests.push(structuredClone(current))
      return requests.length===1?response({tool_calls:[
        fn('a','private_workspace'),fn('b','bound_mcp','{"query":"天气"}'),
        fn('c','bound_mcp','{"query":"天气"}'),fn('d','bound_mcp','null'),
      ]}):response({content:'资料到了。'})
    },
    execute:async(name,args)=>{runs.push({name,args});return {ok:'群聊资料'}},
  })
  assert.equal(final.text,'资料到了。')
  assert.deepEqual(runs,[{name:'bound_mcp',args:{query:'天气'}}])
  assert.equal(requests[1].tools,undefined)
  assert.equal(requests[1].messages.filter(m=>m.role==='tool').length,4)
  assert.match(requests[1].messages.find(m=>m.tool_call_id==='b').content,/群聊资料/)
})
test('群聊工具被拒绝不会执行下一阶段的副作用，取消会结束续轮',async()=>{
  const controller=new AbortController()
  let requests=0
  await assert.rejects(runCircleToolTurn({messages:[],tools,signal:controller.signal,
    request:async()=>{requests++;return response({tool_calls:[fn('a','bound_mcp')]})},
    execute:async()=>{controller.abort();throw Error('取消')},
  }),{name:'AbortError'})
  assert.equal(requests,1)
})
