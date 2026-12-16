import {createHash} from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import {buildBackupPayload, savePreUpdateBackup} from '../src/backupService.mjs'

function storage(entries) { const m=new Map(Object.entries(entries)); return {get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null} }
test('整体备份统一收集本地设置、附件及素材', async () => {
  const payload=await buildBackupPayload('full',['a'],{storage:storage({'ai-home.messages':'history','ai-home.sessionToken':'private'}),localMode:true,collectMemorySnapshot:async()=>({memories:[],emotions:[]}),collectIndexed:async()=>({attachments:[{id:'a'}],customAssets:{background:'b'}})})
  assert.equal(payload.data.local['ai-home.messages'],'history')
  assert.equal(payload.data.local['ai-home.sessionToken'],undefined)
  assert.equal(payload.data.indexed.attachments.length,1)
  assert.equal(payload.data.indexed.customAssets.background,'b')
})
test('云端记忆与密钥读取失败时终止备份', async () => {
  const opts={storage:storage({}),localMode:false,fetchApi:async()=>new Response('',{status:500})}
  await assert.rejects(buildBackupPayload('full',['a'],opts),/读取失败/)
})
test('更新前备份轻量化：今日已备份直接跳过，不整理数据', async () => {
  const today=new Date(); const pad=n=>String(n).padStart(2,'0')
  const date=today.getFullYear()+'-'+pad(today.getMonth()+1)+'-'+pad(today.getDate())
  const store=storage({'qijian.backupPlan.index.v1':JSON.stringify([{name:'栖间-自动备份-每日-x.json',date,mode:'daily',categories:{chat:10}}])})
  store.setItem=(k,v)=>{store._m?.set(k,v)}
  let built=false; const progress=[]
  const result=await savePreUpdateBackup(['a'],{available:()=>true,storage:store,build:async()=>{built=true;throw Error('不该整理')},onProgress:i=>progress.push(i)})
  assert.equal(built,false)
  assert.equal(result.skipped,'today')
  assert.equal(result.hasFallback,true)
  assert.match(progress.at(-1).label,/今天已经备份过/)
})
test('更新前备份只存变化的分类并报进度，失败不留假成功', async () => {
  const m=new Map()
  const store={get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v))}
  const files=new Map()
  const payload=()=>({app:'qijian',kind:'full',version:1,exportedAt:new Date().toISOString(),data:{local:{'ai-home.conversations':'{}','ai-home.messages':'hello'},server:{}}})
  const opts={available:()=>true,storage:store,build:async()=>payload(),
    list:()=>[...files].map(([name,content])=>({name,size:content.length,modifiedAt:Date.now()})),
    save:(n,c)=>{files.set(n,c);return {ok:true,name:n}},read:n=>({ok:true,content:files.get(n)}),remove:n=>files.delete(n)}
  const progress=[]
  const first=await savePreUpdateBackup(['a'],{...opts,onProgress:i=>progress.push(i)})
  assert.equal(first.saved.length,1)
  assert.ok(progress.some(i=>/核对/.test(i.label))&&progress.some(i=>i.percent===100))
  // 第二次同日：今日已备份跳过
  assert.equal((await savePreUpdateBackup(['a'],opts)).skipped,'today')
  await assert.rejects(savePreUpdateBackup(['a'],{...opts,force:true,build:async()=>({...payload(),data:{local:{'ai-home.messages':'changed'},server:{}}}),save:()=>({ok:false,error:'磁盘已满'})}),/磁盘已满/)
  await assert.rejects(savePreUpdateBackup(['a'],{...opts,available:()=>false}),/不可用/)
  await assert.rejects(savePreUpdateBackup(['a'],{...opts,force:true,requiredState:{conversations:{a:[1]}}}),/最新聊天尚未保存/)
  await assert.rejects(savePreUpdateBackup(['a'],{...opts,force:true,verify:()=>false}),/数据发生变化/)
})
test('更新前备份大库增量耗时：变化小则只打包变化类', async () => {
  const m=new Map()
  const store={get length(){return m.size},key:i=>[...m.keys()][i]??null,getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v))}
  const files=new Map()
  const big='x'.repeat(2000)
  const make=chat=>({app:'qijian',kind:'full',version:1,exportedAt:new Date().toISOString(),data:{local:{'ai-home.conversations':'{}','ai-home.messages':chat,'ai-home.memoryBig':big.repeat(500)},server:{}}})
  let current=make(big.repeat(500))
  const opts={available:()=>true,storage:store,build:async()=>current,
    list:()=>[...files].map(([name,content])=>({name,size:content.length,modifiedAt:Date.now()})),
    save:(n,c)=>{files.set(n,c);return {ok:true,name:n}},read:n=>({ok:true,content:files.get(n)}),remove:n=>files.delete(n)}
  await savePreUpdateBackup(['a'],opts)
  current=make(big.repeat(500)+'新消息')
  const started=Date.now()
  const result=await savePreUpdateBackup(['a'],{...opts,force:true})
  const elapsed=Date.now()-started
  assert.deepEqual(result.categories,['chat'])
  assert.ok(elapsed<5000,'大库增量应秒级完成，实际 '+elapsed+'ms')
})


test('云端备份包含经过校验的服务器图片原始 ID 和内容',async()=>{
  const bytes=Buffer.from('server-image'), id='11111111-1111-4111-8111-111111111111'
  const metadata={id,name:'image.png',mime:'image/png',size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),created_at:'2026-01-01T00:00:00Z'}
  const fetchApi=async url=>{if(url==='/api/backups/attachments')return Response.json({version:1,attachments:[metadata]});if(url==='/api/attachments/'+id)return new Response(bytes);throw Error(url)}
  const payload=await buildBackupPayload('chat',[],{storage:storage({}),localMode:false,fetchApi,collectIndexed:async()=>({attachments:[]})})
  assert.equal(payload.data.server.attachments[0].id,id)
  assert.equal(payload.data.server.attachments[0].data,bytes.toString('base64'))
})

test('服务器附件损坏或服务器过旧时拒绝生成不完整备份',async()=>{
  const id='11111111-1111-4111-8111-111111111111', bytes=Buffer.from('corrupt')
  const meta={id,name:'a.png',mime:'image/png',size:bytes.length,sha256:'0'.repeat(64),created_at:'2026-01-01T00:00:00Z'}
  const opts={storage:storage({}),localMode:false,collectIndexed:async()=>({attachments:[]}),fetchApi:async url=>url==='/api/backups/attachments'?Response.json({version:1,attachments:[meta]}):new Response(bytes)}
  await assert.rejects(buildBackupPayload('chat',[],opts),/校验失败/)
  await assert.rejects(buildBackupPayload('chat',[],{...opts,fetchApi:async()=>new Response('',{status:404})}),/不支持附件备份/)
})

test('旧服务器未提供已有向量时拒绝生成不完整的记忆备份',async()=>{
  const fetchApi=async url=>url.startsWith('/api/memory/records?')?Response.json({records:[{id:'x',person:'assistant-first',hasEmbedding:true}]}):Response.json({keys:{}})
  await assert.rejects(buildBackupPayload('memory',['assistant-first'],{storage:storage({}),localMode:false,fetchApi}),/记忆向量/)
})


test('MCP 分类备份保存服务器服务与助手绑定，旧服务器不能伪装成功',async()=>{
  const mcp={version:1,services:[{id:'id'}],bindings:[{person:'a'}]}
  const options={storage:storage({}),localMode:false,fetchApi:async url=>url==='/api/backups/mcp'?Response.json(mcp):new Response('',{status:404})}
  const payload=await buildBackupPayload('mcp',[],options)
  assert.deepEqual(payload.data.server.mcp,mcp)
  await assert.rejects(buildBackupPayload('mcp',[],{...options,fetchApi:async()=>new Response('',{status:404})}),/不支持 MCP/)
})

test('服务器整体备份包含任务，旧服务器不产生缺项备份',async()=>{
  const tables={scheduled_tasks:[{id:'task'}]}
  const fetchApi=async url=>{
    if(url==='/api/keys') return Response.json({keys:{}})
    if(url==='/api/backups/records') return Response.json({version:1,tables})
    if(url==='/api/backups/mcp') return Response.json({version:1,services:[],bindings:[]})
    if(url==='/api/backups/attachments') return Response.json({version:1,attachments:[]})
    throw Error(url)
  }
  const options={storage:storage({}),localMode:false,fetchApi,collectIndexed:async()=>({attachments:[]})}
  const payload=await buildBackupPayload('full',[],options)
  assert.deepEqual(payload.data.server.records.tables,tables)
  await assert.rejects(buildBackupPayload('full',[],{...options,fetchApi:async url=>url==='/api/backups/records'?new Response('',{status:404}):fetchApi(url)}),/不支持任务备份/)
})
