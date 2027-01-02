import {test} from 'node:test'
import assert from 'node:assert/strict'
import {buildSandboxContainer,buildSandboxDocument,clampInlineHeight,normalizeSandboxConfig,parseSandboxMessage,sandboxStateKey,SANDBOX_MAX_INLINE_HEIGHT} from '../src/sandboxCard.mjs'

const prepared={html:'<button onclick="go()">点我</button>',styles:[],scripts:[{code:'function go(){}',type:''}],links:[]}

test('真沙盒文档：普通写法原样、隔离面齐全、无 Worker 管线',()=>{
  const doc=buildSandboxDocument({prepared,token:'tok',theme:{'--ink':'#111','--scheme':'light'},initialState:{n:2}})
  assert.ok(doc.includes('<button onclick="go()">点我</button>'))
  assert.ok(doc.includes('function go(){}'))
  for(const rule of ["default-src 'none'","script-src 'unsafe-inline'","connect-src 'none'",
    "form-action 'none'","base-uri 'none'","frame-src 'none'","object-src 'none'","worker-src 'none'",
    'img-src data: blob:'])assert.ok(doc.includes(rule),rule)
  assert.doesNotMatch(doc,/new Worker|allow-same-origin/)
  // 桥五件套：高度/状态/错误/全屏/主题 + 心跳熔断 + 旧协议垫片
  for(const mark of ["post('height'","post('error'","post('heartbeat'","post('fullscreen'",
    "m.kind==='theme'","setState","onAction","data-action","securitypolicyviolation"])
    assert.ok(doc.includes(mark),mark)
})

test('桥验 source：伪造来源/旧 token/同源冒充/畸形字段全拒',()=>{
  const source={},token='tok'
  const ok={channel:'qijian-sandbox-v2',token,kind:'height',height:320}
  assert.deepEqual(parseSandboxMessage({source,origin:'null',data:ok},source,token),{kind:'height',height:320})
  assert.equal(parseSandboxMessage({source:{},origin:'null',data:ok},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'https://app.test',data:ok},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'null',data:{...ok,token:'old'}},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'null',data:{...ok,kind:'eval'}},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'null',data:{...ok,height:'320'}},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'null',data:{channel:'qijian-sandbox-v2',token,kind:'request',id:1,op:'eval'}},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'null',data:null},source,token),null)
  assert.equal(parseSandboxMessage({source,origin:'null',data:ok},null,token),null)
})

test('高度整体展开封顶：超高保留滚动和全屏入口',()=>{
  assert.equal(clampInlineHeight(200),200)
  assert.equal(clampInlineHeight(10),48)
  assert.equal(clampInlineHeight(99999),SANDBOX_MAX_INLINE_HEIGHT)
  assert.equal(clampInlineHeight(Number.NaN),48)
})

test('状态键按内容认卡：同内容同键、改内容换键、不同主人隔离',()=>{
  assert.equal(sandboxStateKey('a','<p>x</p>'),sandboxStateKey('a','<p>x</p>'))
  assert.notEqual(sandboxStateKey('a','<p>x</p>'),sandboxStateKey('a','<p>y</p>'))
  assert.notEqual(sandboxStateKey('a','<p>x</p>'),sandboxStateKey('b','<p>x</p>'))
})

test('微件配置限额放宽到普通小应用量级，损坏仍抛错不冒充',()=>{
  const config=normalizeSandboxConfig({html:'<p>'+'x'.repeat(12000)+'</p>',js:'x'.repeat(15000)})
  assert.equal(config.js.length,15000)
  assert.throws(()=>normalizeSandboxConfig(null))
  assert.throws(()=>normalizeSandboxConfig({html:'<p>x</p>',js:'x'.repeat(20001)}))
})

test('外层可信沙盒禁止子卡自行导航，并保持消息来源隔离',()=>{
  const doc=buildSandboxContainer({prepared,token:'tok',theme:{},initialState:{}})
  assert.ok(doc.includes("frame-src 'none'"))
  assert.ok(doc.includes('sandbox="allow-scripts"'))
  assert.ok(doc.includes('e.source===child.contentWindow&&e.origin==="null"'))
  assert.ok(doc.includes('e.source===parent'))
  assert.ok(doc.includes('m.token!==token'))
  assert.ok(!doc.includes('<button onclick="go()">'))
})
