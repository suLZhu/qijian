import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createChatToolMountPlan,TOOL_LOOKUP} from '../src/chatToolMountPlan.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {runCircleToolTurn} from '../src/circleTools.mjs'
import {fetchPublic} from '../src/webRead.mjs'
import {publicWebFetch as nativeWebFetch} from '../src/nativeSystem.mjs'
import {publicWebFetch as serverWebFetch} from '../src/server/outboundFetch.mjs'
const def=name=>({type:'function',function:{name,description:name,parameters:{type:'object'}}})
const sse=delta=>new Response('data: '+JSON.stringify({choices:[{delta}]})+'\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
test('已禁用 lookup 不会被自适应计划重新挂载',()=>{
  const plan=createChatToolMountPlan(['qijian_capabilities','web_read'].map(def),{allowLookup:false,text:'早安'})
  assert(!plan.schemas().some(t=>t.function.name===TOOL_LOOKUP))
  assert.deepEqual(plan.lookup('web_read').loaded,[])
})
test('群聊工具池和当前模型实际提交不混淆，失败原样返工具结果',async()=>{
  const tools=['qijian_capabilities','web_read','private_album'].map(def)
  const plan=createChatToolMountPlan(tools,{text:'早安'})
  let n=0,claimed
  await runCircleToolTurn({messages:[],tools,plan,roundLimit:4,request:async body=>{
    if(++n===1)return sse({tool_calls:[{index:0,id:'caps',function:{name:'qijian_capabilities',arguments:'{}'}}]})
    const result=JSON.parse(body.messages.at(-1).content)
    assert.equal(result.categories.find(c=>c.id==='web').tools.find(t=>t.name==='web_read').submitted,false)
    return sse({content:'知道了'})
  },execute:async(name,args,submittedNames)=>{
    claimed=submittedNames
    return buildCapabilities({toolNames:tools.map(t=>t.function.name),submittedNames,scene:'group',lookupAvailable:submittedNames.includes(TOOL_LOOKUP)})
  }})
  assert(!claimed.includes('web_read'))
  n=0
  await runCircleToolTurn({messages:[],tools:[def('web_read')],request:async body=>{
    if(++n===1)return sse({tool_calls:[{index:0,id:'web',function:{name:'web_read',arguments:'{}'}}]})
    assert.match(body.messages.at(-1).content,/fixture refused/)
    assert.equal(JSON.parse(body.messages.at(-1).content).ok,false)
    return sse({content:'未完成'})
  },execute:async()=>({isError:true,content:[{text:'fixture refused'}]})})
})
test('媒体无正文只有真正暂存时允许结束',async()=>{
  const args={messages:[],tools:[],request:async()=>sse({}),execute:async()=>null}
  await assert.rejects(runCircleToolTurn(args),/没有返回可显示/)
  assert.equal((await runCircleToolTurn({...args,canFinishWithoutText:()=>true})).text,'')
})
test('DNS 失败、空结果、混合公网私网都不触及运输层；每跳校验',async()=>{
  const deny=[async()=>{throw Error('DNS failed')},async()=>[],async()=>['8.8.8.8','192.168.0.2']]
  for(const resolveHost of deny){
    let calls=0
    await assert.rejects(fetchPublic('https://fixture.invalid/',{resolveHost,fetchImpl:async()=>{calls++;return new Response('x')}}),/解析/)
    assert.equal(calls,0)
  }
  let count=0
  await assert.rejects(fetchPublic('https://first.invalid/',{resolveHost:async h=>h==='first.invalid'?['8.8.8.8']:['192.168.0.1'],fetchImpl:async()=>{count++;return new Response(null,{status:302,headers:{location:'https://second.invalid/'}})}}),/解析到内网/)
  assert.equal(count,1)
  assert.throws(()=>serverWebFetch('http://127.0.0.1/'),/拦截/)
  assert.throws(()=>nativeWebFetch('https://fixture.invalid/'),/安全读取/)
})
test('模型桥不为网页放开重定向，网页桥独立入口',()=>{
 const native=readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java',import.meta.url),'utf8')
 assert.match(native,/public void publicWebHttp/)
 assert.match(native,/status >= 300 && status < 400 && !publicManual\)\s*throw/) // 模型桥 3xx 抛错；公开读页路（publicWebHttp/modelHttpPublic）交回逐跳
 const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
 assert.match(app,/const preflightToolPolicy=chatPrefs.toolsEnabled&&!privateTurn&&options.agent\?\.allowTools!==false/)
 assert.match(app,/dynamicTail:\[\{content:dynamicCoreContext,priority:95\}/)
 assert.match(app,/submittedNames, mcpServices|submittedNames,mcpServices/)
})
