import test from 'node:test'
import assert from 'node:assert/strict'
import {lockPermissions,lockEventContext,crossUnlockGroupLine,claimCrossUnlockGroupLine,unlockCard,stashUnlockEvent,takeUnlockEvent,unlockEventContext,PIN_REVEAL_HINT,YANWEIXI,YANSHUO} from '../src/appLockPlay.mjs'

test('分助手权限：晏未晞锁定解锁查询，言朔仅解锁',()=>{
  assert.deepEqual(lockPermissions(YANWEIXI),{lock:true,unlock:true,query:true})
  assert.deepEqual(lockPermissions(YANSHUO),{lock:false,unlock:true,query:false})
  assert.deepEqual(lockPermissions('other'),{lock:false,unlock:false,query:false})
})
test('锁定事件上下文与跨助手解锁群聊互动',()=>{
  const ctx=lockEventContext({app:'抖音',reason:'说晚安后刷抖音',remainingMs:12*60000,playClicks:3})
  assert.match(ctx,/抖音/);assert.match(ctx,/3 次/);assert.match(ctx,/不要擅自延长/)
  assert.match(crossUnlockGroupLine({locker:YANWEIXI,unlocker:YANSHUO,playEnabled:true},()=>0),/@言朔/)
  assert.equal(crossUnlockGroupLine({locker:YANWEIXI,unlocker:YANSHUO,playEnabled:false}),null)
  assert.equal(crossUnlockGroupLine({locker:YANWEIXI,unlocker:YANSHUO,playEnabled:true,alreadySent:true}),null)
  assert.equal(crossUnlockGroupLine({locker:YANSHUO,unlocker:YANWEIXI,playEnabled:true}),null)
})
test('群聊台词 once：同一把锁只认领一次，新锁可再说',()=>{
  const store={data:{},getItem(k){return this.data[k]||null},setItem(k,v){this.data[k]=v}}
  const input={locker:YANWEIXI,unlocker:YANSHUO,playEnabled:true,episode:'com.x|123'}
  assert.match(claimCrossUnlockGroupLine(input,store,()=>0),/@言朔/)
  assert.equal(claimCrossUnlockGroupLine(input,store,()=>0),null)
  assert.match(claimCrossUnlockGroupLine({...input,episode:'com.x|456'},store,()=>0),/@言朔/)
  assert.equal(claimCrossUnlockGroupLine({...input,episode:'com.y|1',playEnabled:false},store),null)
})

test('言朔解锁卡片：助手自写优先，无则本地文案，晏未晞不弹',()=>{
  const card=unlockCard({unlocker:YANSHUO,message:'已解锁。别告诉晏未晞，今晚我护着你。',app:'抖音',locker:YANWEIXI},()=>0)
  assert.equal(card.title,'已解锁');assert.match(card.message,/别告诉晏未晞/);assert.equal(card.face,'🙄')
  assert.match(unlockCard({unlocker:YANSHUO,app:'抖音'},()=>0).message,/已解锁|解开|好了/)
  assert.equal(unlockCard({unlocker:YANWEIXI}),null)
})
test('解锁事件连通言朔记忆上下文，不进晏未晞',()=>{
  const store={data:{},getItem(k){return this.data[k]||null},setItem(k,v){this.data[k]=v},removeItem(k){delete this.data[k]}}
  stashUnlockEvent(unlockCard({unlocker:YANSHUO,message:'已解锁。别告诉晏未晞。',app:'抖音'},()=>0),store)
  assert.equal(takeUnlockEvent(YANWEIXI,store),null)
  const ctx=unlockEventContext(takeUnlockEvent(YANSHUO,store))
  assert.match(ctx,/偷偷帮用户解开/);assert.match(ctx,/不要主动向晏未晞告密/)
  assert.equal(takeUnlockEvent(YANSHUO,store),null) // 消费一次
  assert.match(PIN_REVEAL_HINT,/长按头像/)
})
