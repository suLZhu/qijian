import test from 'node:test'
import assert from 'node:assert/strict'
import {HOME_LIFE_KEY,normalizeHomeLifeState,postDotCount,runHomeTool} from '../src/homeLife.mjs'
import {mergeBackupBoundaryValue} from '../src/backupSlim.mjs'
const now=new Date('2026-12-31T20:00:00+08:00')
const at='2027-01-01T00:23:00+08:00',iso=new Date(at).toISOString()
const assistants=[{id:'a',name:'晏未晞'}]
function fixture(){
  let raw=null
  const run=(actorId,args,time=now)=>runHomeTool('post_office',args,{actorId,assistants,userName:'阿懒',load:()=>raw,save:async value=>{raw=value;return 'written'},now:time})
  return {run,read:()=>normalizeHomeLifeState(raw).state,raw:()=>raw,set:value=>{raw=value}}
}
test('未来信草稿保存日期与分钟，备份恢复仍为原时刻，封存前及分钟之前不得送达',async()=>{
  const h=fixture()
  const draft=(await h.run('user',{operation:'compose',kind:'future',to:'a',body:'约定的话',deliverAt:at})).letter
  assert.equal(draft.status,'draft')
  assert.equal(draft.deliverAt,iso)
  assert.equal((await h.run('a',{operation:'list'})).total,0)
  const backup=h.raw()
  h.set(mergeBackupBoundaryValue(HOME_LIFE_KEY,null,backup))
  assert.equal(h.read().letters[0].deliverAt,iso)
  const beforeSeal=await h.run('user',{operation:'read',id:draft.id})
  assert.equal(beforeSeal.letter.deliverAt,iso)
  const sealed=(await h.run('user',{operation:'seal',id:draft.id})).letter
  assert.equal(sealed.deliverAt,iso)
  assert.equal(sealed.status,'sealed')
  assert.equal(sealed.body,'')
  await assert.rejects(h.run('a',{operation:'read',id:draft.id},new Date(Date.parse(at)-1)),/打不开/)
  assert.equal(postDotCount(h.read(),'a'),0)
  const delivered=await h.run('a',{operation:'read',id:draft.id},new Date(at))
  assert.equal(delivered.letter.deliveredAt,iso)
  assert.equal(delivered.letter.body,'约定的话')
  assert.equal(postDotCount(h.read(),'a'),1)
})
test('旧稿可在封存时首次指定时间，已封存旧件不变；过期预约不默默改成早上八点',async()=>{
  const h=fixture()
  const old=(await h.run('user',{operation:'compose',kind:'future',to:'a',body:'旧稿'})).letter
  assert.equal(old.deliverAt,null)
  await assert.rejects(h.run('user',{operation:'seal',id:old.id}),/送达日期和时间/)
  await h.run('user',{operation:'update',id:old.id,deliverAt:at})
  const scheduled=h.read().letters[0]
  assert.equal(scheduled.deliverAt,iso)
  await assert.rejects(h.run('user',{operation:'seal',id:old.id},new Date(Date.parse(at)+1)),/将来/)
  assert.equal(h.read().letters[0].status,'draft')
  const later='2027-01-01T18:37:00+08:00'
  await h.run('user',{operation:'seal',id:old.id,deliverAt:later})
  h.set(mergeBackupBoundaryValue(HOME_LIFE_KEY,null,h.raw()))
  assert.equal(h.read().letters[0].deliverAt,new Date(later).toISOString())
  assert.equal(h.read().letters[0].status,'sealed')
  await assert.rejects(h.run('user',{operation:'update',id:old.id,deliverAt:at}),/封存/)
})
