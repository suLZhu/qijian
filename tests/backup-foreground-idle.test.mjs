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

test('手机输入法不依赖 keydown，input 与 compositionupdate 也刷新交互时间',async()=>{
 const source=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/perfYield.mjs',import.meta.url),'utf8'))
 assert.match(source,/['"]input['"]/)
 assert.match(source,/['"]compositionupdate['"]/)
 const app=await import('node:fs').then(fs=>fs.readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8'))
 const part=app.slice(app.indexOf('let running=false\n    const idleController=new AbortController()',app.indexOf('const localDreamCheckedAt')),app.indexOf('memoryMaintenanceTick.current=async()=>'))
 assert.match(part,/await waitForQuietIdle\(\{quietMs:8000,foregroundOnly:true,signal:idleController.signal\}\)/)
 assert.match(part,/!quiet&&!document.hidden/)
 assert.match(part,/idleController.abort\(\)/)
})
