import test from 'node:test'
import assert from 'node:assert/strict'
import {lockPermissions,pickPlayLine,LOCK_PLAY_LINES,lockEventContext,crossUnlockGroupLine,recordLockAudit,readLockAudit,unlockCard,stashUnlockEvent,takeUnlockEvent,unlockEventContext,PIN_REVEAL_HINT,YANWEIXI,YANSHUO} from '../src/appLockPlay.mjs'

test('分助手权限：晏未晞锁定解锁查询，言朔仅解锁',()=>{
  assert.deepEqual(lockPermissions(YANWEIXI),{lock:true,unlock:true,query:true})
  assert.deepEqual(lockPermissions(YANSHUO),{lock:false,unlock:true,query:false})
  assert.deepEqual(lockPermissions('other'),{lock:false,unlock:false,query:false})
})
test('蒙混文案不短期重复且含用户原例',()=>{
  assert.ok(LOCK_PLAY_LINES[YANWEIXI].includes('顾小懒，你的小算盘我隔着屏幕都听见了。'))
  let recent=[];const seen=[]
  for(let n=0;n<12;n++){const row=pickPlayLine(YANWEIXI,recent,()=>0);seen.push(row.i);recent.push(row.i)}
  for(let n=1;n<seen.length;n++)assert.notEqual(seen[n],seen[n-1])
  assert.equal(LOCK_PLAY_LINES[YANSHUO],undefined) // 言朔没有锁定页
  assert.ok(LOCK_PLAY_LINES[YANWEIXI].includes(pickPlayLine(YANSHUO,[],()=>0).text))
})
test('锁定事件上下文与跨助手解锁群聊互动',()=>{
  const ctx=lockEventContext({app:'抖音',reason:'说晚安后刷抖音',remainingMs:12*60000,playClicks:3})
  assert.match(ctx,/抖音/);assert.match(ctx,/3 次/);assert.match(ctx,/不要擅自延长/)
  assert.match(crossUnlockGroupLine({locker:YANWEIXI,unlocker:YANSHUO,playEnabled:true},()=>0),/@言朔/)
  assert.equal(crossUnlockGroupLine({locker:YANWEIXI,unlocker:YANSHUO,playEnabled:false}),null)
  assert.equal(crossUnlockGroupLine({locker:YANWEIXI,unlocker:YANSHUO,playEnabled:true,alreadySent:true}),null)
  assert.equal(crossUnlockGroupLine({locker:YANSHUO,unlocker:YANWEIXI,playEnabled:true}),null)
})
test('审计记录锁定解锁',()=>{
  const store={data:{},getItem(k){return this.data[k]||null},setItem(k,v){this.data[k]=v}}
  recordLockAudit({action:'lock',assistantId:YANWEIXI,app:'抖音',ok:true},store)
  recordLockAudit({action:'unlock',assistantId:YANSHUO,app:'抖音',ok:true,by:'cross'},store)
  const rows=readLockAudit(store);assert.equal(rows.length,2);assert.equal(rows[1].by,'cross')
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
