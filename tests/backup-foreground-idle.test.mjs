import test from 'node:test'
import assert from 'node:assert/strict'
import {waitForQuietIdle,noteInteraction} from '../src/perfYield.mjs'
test('备份前已切后台：普通维护仍可空闲，但大备份不得以后台为空闲开始',async()=>{
 const old=globalThis.document
 globalThis.document={hidden:true,addEventListener(){}}
 try{
  assert.equal(await waitForQuietIdle({quietMs:0,foregroundOnly:true}),false)
  assert.equal(await waitForQuietIdle({quietMs:0}),true)
 }finally{globalThis.document=old}
})
test('等待空闲后回调时已切后台：仍禁止开始；回前台再等待可开始',async()=>{
 const oldDoc=globalThis.document,oldWin=globalThis.window
 const doc={hidden:false,addEventListener(){}}
 globalThis.document=doc
 globalThis.window={requestIdleCallback(fn){queueMicrotask(()=>{doc.hidden=true;fn()});return 1},cancelIdleCallback(){}}
 try{
  noteInteraction()
  assert.equal(await waitForQuietIdle({quietMs:0,foregroundOnly:true}),false)
  doc.hidden=false
  globalThis.window={requestIdleCallback(fn){queueMicrotask(fn);return 2},cancelIdleCallback(){}}
  assert.equal(await waitForQuietIdle({quietMs:0,foregroundOnly:true}),true)
 }finally{globalThis.document=oldDoc;globalThis.window=oldWin}
})
test('被卸载的检查不再继续等待或大备份',async()=>{
 const controller=new AbortController();controller.abort()
 assert.equal(await waitForQuietIdle({foregroundOnly:true,signal:controller.signal}),false)
})

test('切回前台重置安静期，IME 输入也让行，不把后台停留时间视为空闲授权',async()=>{
 const oldDoc=globalThis.document,oldWin=globalThis.window
 const callbacks=new Map(),oldNow=Date.now
 let now=3000
 Date.now=()=>now
 const doc={hidden:false,addEventListener(type,fn){callbacks.set(type,fn)}}
 globalThis.document=doc;globalThis.window={addEventListener(type,fn){callbacks.set(type,fn)}}
 try{
  const perf=await import('../src/perfYield.mjs?resume-fixture')
  now+=60000
  doc.hidden=true;callbacks.get('visibilitychange')()
  assert.equal(perf.msSinceInteraction(),60000)
  doc.hidden=false;callbacks.get('visibilitychange')()
  assert.equal(perf.msSinceInteraction(),0)
  now+=9000;callbacks.get('compositionupdate')()
  assert.equal(perf.msSinceInteraction(),0)
  now+=9000;callbacks.get('input')()
  assert.equal(perf.msSinceInteraction(),0)
 }finally{globalThis.document=oldDoc;globalThis.window=oldWin;Date.now=oldNow}
})

test('仅超时触发的idle回调不启动后台重任务',async()=>{
 const oldDoc=globalThis.document,oldWin=globalThis.window
 const controller=new AbortController()
 let attempts=0
 globalThis.document={hidden:false,addEventListener(){}}
 globalThis.window={requestIdleCallback(fn){attempts++;queueMicrotask(()=>{fn({didTimeout:true,timeRemaining:()=>0});controller.abort()});return attempts},cancelIdleCallback(){}}
 try{
  assert.equal(await waitForQuietIdle({quietMs:0,pollMs:1,foregroundOnly:true,signal:controller.signal}),false)
  assert.equal(attempts,1)
 }finally{globalThis.document=oldDoc;globalThis.window=oldWin}
})

test('夜梦 tick 回前台等安静（236 移植），不整取旧记忆维护 tick',async()=>{
 const app=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8'))
 const start=app.indexOf('// 夜梦后台')
 const part=app.slice(start,app.indexOf('function recognitionRoute',start))
 assert.match(part,/waitForQuietIdle\(\{quietMs:8000,foregroundOnly:true,signal:idleController\.signal\}\)/)
 assert.match(part,/!quiet&&!document\.hidden/)
 assert.match(part,/runAssistantDream\(assistant\.id,false\)/)
 assert.doesNotMatch(part,/memoryMaintenanceTick/)
})
