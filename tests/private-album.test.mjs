import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import {exportAlbumSnapshot,listAlbum,restoreAlbumSnapshot} from '../src/albumStore.mjs'
import {isPrivateAlbumTool,privateAlbumToolSchemas,runPrivateAlbumTool} from '../src/privateAlbum.mjs'

const values=new Map()
globalThis.localStorage={getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value)}
const png=new Blob([new Uint8Array([137,80,78,71,13,10,26,10,1,2,3])],{type:'image/png'})
const assistants=[{id:'album-a',name:'晏未晞'},{id:'album-b',name:'言朔'}]
const resolveImage=async query=>{
  if(query.messageId==='msg-photo')return {blob:png,sourceKind:'chat',messageId:'msg-photo',
    conversationId:'conv-1',senderName:'顾惟',at:'2026-12-20T10:00:00.000Z',name:'晚霞.png'}
  if(query.assetId==='asset-gen')return {blob:png,sourceKind:'generated',senderName:'晏未晞',
    at:'2026-12-23T01:00:00.000Z',name:'生成图片.png'}
  if(query.latest)return {blob:png,sourceKind:'chat',messageId:'msg-latest',
    conversationId:'conv-1',senderName:'顾惟',at:'2026-12-22T09:00:00.000Z',name:'最近.png'}
  return null
}
const run=(assistantId,args)=>runPrivateAlbumTool('private_album',args,{assistantId,assistants,resolveImage})

test('工具注册与 schema：private_album 单工具，operation 齐全',()=>{
  assert.equal(isPrivateAlbumTool('private_album'),true)
  assert.equal(isPrivateAlbumTool('candy_collect'),false)
  const schemas=privateAlbumToolSchemas()
  assert.equal(schemas.length,1)
  assert.deepEqual(schemas[0].function.parameters.properties.operation.enum,
    ['save','list','get','update','delete','restore','purge','share'])
  assert.match(schemas[0].function.description,/不做任务、不汇报/)
})

test('助手自己存聊天图与生图：说明来源时间落行，隔离，幂等',async()=>{
  const saved=await run('album-a',{operation:'save',messageId:'msg-photo',note:'她发的晚霞',idempotencyKey:'k1'})
  assert.equal(saved.ok,true)
  assert.equal(saved.photo.note,'她发的晚霞')
  assert.equal(saved.photo.savedBy,'assistant')
  assert.equal(saved.photo.sourceKind,'chat')
  assert.equal(saved.photo.sourceSenderName,'顾惟')
  assert.equal(saved.photo.date,'2026-12-20')
  assert.match(saved.message,/原消息删掉|仍在/)
  const again=await run('album-a',{operation:'save',messageId:'msg-photo',idempotencyKey:'k1'})
  assert.equal(again.duplicate,true)
  assert.equal(again.photo.id,saved.photo.id)
  const generated=await run('album-a',{operation:'save',assetId:'asset-gen',note:'自己画的',pinned:true})
  assert.equal(generated.photo.sourceKind,'generated')
  assert.equal(generated.photo.pinned,true)
  // 隔离：另一位相册为空，越权 get 找不到
  assert.equal((await run('album-b',{operation:'list'})).total,0)
  await assert.rejects(run('album-b',{operation:'get',id:saved.photo.id}),/找不到/)
  await assert.rejects(run('album-b',{operation:'delete',id:saved.photo.id}),/找不到/)
  // args 里伪造 assistantId 不生效（身份只认绑定）
  const forged=await runPrivateAlbumTool('private_album',
    {operation:'list',assistantId:'album-a'},{assistantId:'album-b',assistants,resolveImage})
  assert.equal(forged.total,0)
  // 找不到真实图片如实报错，不编造
  await assert.rejects(run('album-a',{operation:'save',messageId:'nope'}),/找不到这张真实图片/)
})

test('列/看/改/删/恢复/彻底删与分享单件',async()=>{
  const latest=await run('album-a',{operation:'save',latest:true,note:'最近一张'})
  const list=await run('album-a',{operation:'list',limit:2})
  assert.equal(list.total,3)
  assert.equal(list.photos.length,2)
  assert.ok(list.nextOffset)
  const got=await run('album-a',{operation:'get',id:latest.photo.id})
  assert.equal(got.photo.note,'最近一张')
  const updated=await run('album-a',{operation:'update',id:latest.photo.id,note:'改过的说明',date:'2026-12-21'})
  assert.equal(updated.photo.note,'改过的说明')
  assert.equal(updated.photo.date,'2026-12-21')
  // 分享单件：复制进对方相册，标明分享者，自己这份还在，重复分享不重复
  const shared=await run('album-a',{operation:'share',id:latest.photo.id,targetAssistantId:'album-b'})
  assert.equal(shared.photo.sourceKind,'shared')
  assert.equal(shared.photo.sharedFromName,'晏未晞')
  assert.equal((await run('album-b',{operation:'list'})).total,1)
  assert.equal((await run('album-a',{operation:'list'})).total,3)
  const sharedAgain=await run('album-a',{operation:'share',id:latest.photo.id,targetAssistantId:'album-b'})
  assert.equal(sharedAgain.duplicate,true)
  await assert.rejects(run('album-a',{operation:'share',id:latest.photo.id,targetAssistantId:'album-a'}),/自己/)
  // 删除进回收站可恢复；purge 只删回收站且连原件清
  await run('album-a',{operation:'delete',id:latest.photo.id})
  assert.equal((await run('album-a',{operation:'list'})).total,2)
  assert.equal((await run('album-a',{operation:'list',trash:true})).total,1)
  await run('album-a',{operation:'restore',id:latest.photo.id})
  assert.equal((await run('album-a',{operation:'list'})).total,3)
  await assert.rejects(run('album-a',{operation:'purge',id:latest.photo.id}),/回收站/)
  await run('album-a',{operation:'delete',id:latest.photo.id})
  await run('album-a',{operation:'purge',id:latest.photo.id})
  assert.equal((await run('album-a',{operation:'list',trash:true})).total,0)
  assert.equal((await listAlbum('album-a')).some(row=>row.id===latest.photo.id),false)
})

test('备份恢复带来源元数据与原件，回收站标记不复活',async()=>{
  const snapshot=await exportAlbumSnapshot()
  const mine=snapshot.rows.filter(row=>row.assistantId==='album-a')
  assert.ok(mine.length>=2)
  assert.ok(mine.every(row=>row.savedBy==='assistant'))
  assert.ok(snapshot.assets.length>=mine.length)
  const rollback=await restoreAlbumSnapshot(snapshot,{replace:false})
  assert.equal(typeof rollback,'function')
  const after=await run('album-a',{operation:'list'})
  assert.equal(after.total,2)
  assert.ok(after.photos.some(photo=>photo.sourceKind==='generated'))
})
