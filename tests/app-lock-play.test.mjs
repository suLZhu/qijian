import test from 'node:test'
import assert from 'node:assert/strict'
import {lockPermissions,pickPlayLine,LOCK_PLAY_LINES,lockEventContext,crossUnlockGroupLine,recordLockAudit,readLockAudit,YANWEIXI,YANSHUO} from '../src/appLockPlay.mjs'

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
  assert.ok(pickPlayLine(YANSHUO,[],()=>0).text.length>0)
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
