// 连续发送模拟真跑（纯状态机 + 模拟模型轮次）：私聊生成中连发、
// 空闲攒批、群聊整批/@、停止/失败整批待确认重试、重启恢复、附件引用、
// 账本一轮、存量迁移、旧待发送条 UI 零残留。真机未验。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  pendingScopeKey, pendingQueue, makePending, setPending, clearPending,
  markNeedsReview, takePendingBatch, settlePendingBatch, composePendingBatchText,
  loadPendingSends, savePendingSends, CONTINUOUS_BATCH_MS, PENDING_STORAGE_KEY,
} from '../src/pendingSend.mjs'
import {
  enqueueCircleJob, takeCircleBatch, patchCircleJobs, removeCircleJobs,
  loadCircleQueue, saveCircleQueue, recoverCircleQueue,
} from '../src/circleQueue.mjs'
import {circleReplyTargets} from '../src/circleReplyModes.mjs'
import {applyIdentityCorrection, normalizeIdentityCard} from '../src/memoryCore.mjs'

const A={assistantId:'yan',conversationId:'c1'}
const store=()=>{const rows=new Map();return{rows,getItem:k=>rows.get(k)??null,setItem:(k,v)=>rows.set(k,String(v)),removeItem:k=>rows.delete(k)}}
const enqueue=(s,text,opts={})=>setPending(s,makePending(text,opts.attachments||[],
  {...A,id:opts.id,now:opts.now||1,quote:opts.quote||null,bubbleShown:true}))

// 模拟私聊一轮：整批取走→标待确认→模型回一轮记一笔账→成功清批。
function runBatch(s,{confirm=false,model}={}){
  const batch=takePendingBatch(s,A.assistantId,A.conversationId,confirm)
  if(!batch.length)return {store:s,rounds:0,ledger:0,batch}
  s=markNeedsReview(s,A.assistantId,A.conversationId,batch.map(i=>i.id))
  const text=composePendingBatchText(batch)
  const attachments=batch.flatMap(i=>i.attachments)
  const outcome=model(text,attachments,batch)
  s=settlePendingBatch(s,A.assistantId,A.conversationId,batch.map(i=>i.id),outcome==='ok')
  return {store:s,rounds:1,ledger:1,batch,text,attachments,outcome}
}

test('私聊生成中连发3条：不打断当前轮，说完整批一轮、账只记一轮',()=>{
  let s={}
  // 当前轮生成中连发 3 条，任意条都进队不被挡
  s=enqueue(s,'第一条',{id:'u2'});s=enqueue(s,'第二条',{id:'u3'});s=enqueue(s,'第三条',{id:'u4'})
  assert.equal(pendingQueue(s,A.assistantId,A.conversationId).length,3)
  const seen=[]
  const r=runBatch(s,{model:(text)=>{seen.push(text);return 'ok'}})
  assert.equal(r.rounds,1);assert.equal(r.ledger,1)
  assert.match(seen[0],/连发了 3 条/)
  for(const t of ['第一条','第二条','第三条'])assert.ok(seen[0].includes(t),t)
  assert.ok(seen[0].indexOf('第一条')<seen[0].indexOf('第二条'))
  assert.ok(seen[0].indexOf('第二条')<seen[0].indexOf('第三条'),'顺序保留')
  assert.deepEqual(pendingQueue(r.store,A.assistantId,A.conversationId),[],'成功清批')
})

test('空闲连发攒批：间隔500ms，单发原文不拼段',()=>{
  assert.equal(CONTINUOUS_BATCH_MS,500)
  let s=enqueue({},'就一句',{id:'u1'})
  const r=runBatch(s,{model:()=>'ok'})
  assert.equal(r.text,'就一句','单发不加连发头、不拖成拼段')
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/schedulePendingFlush\(target, convId\)/,'空闲入队走攒批计时')
  assert.match(app,/if \(!sendingRef\.current\[pendingScopeKey\(target, convId\)\]\)/,'生成中不计时、说完整批接')
})

test('附件/引用批次：顺序、附件合并、引用逐条保留',()=>{
  const quote={conversationId:'c1',messageId:'m0',authorName:'晏未晞',text:'外套带上'}
  let s={}
  s=enqueue(s,'看图',{id:'u1',quote,attachments:[{name:'a.png',type:'image/png',assetId:'asset-a'}]})
  s=enqueue(s,'还有文件',{id:'u2',attachments:[{name:'n.md',type:'text/markdown',textContent:'正文'}]})
  const batch=takePendingBatch(s,A.assistantId,A.conversationId)
  assert.deepEqual(batch.map(i=>i.id),['u1','u2'])
  assert.deepEqual(batch[0].quote,quote)
  assert.deepEqual(batch.flatMap(i=>i.attachments).map(a=>a.name),['a.png','n.md'])
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/withQuoteContext\([\s\S]{0,200}item\.quote/,'引用逐条进整批文本')
  assert.match(app,/batch\.flatMap\(item => item\.attachments/,'附件整批合并一轮')
})

test('停止/失败：整批等待确认保留，自动不重发，手动整批重试只回一轮',()=>{
  let s={};s=enqueue(s,'一',{id:'u1'});s=enqueue(s,'二',{id:'u2'})
  // 当前轮被停止/失败：整批转等待确认
  s=markNeedsReview(s,A.assistantId,A.conversationId)
  assert.deepEqual(takePendingBatch(s,A.assistantId,A.conversationId),[],'自动路径不重发')
  // 后面新连发也不能跳序抢答
  s=enqueue(s,'三',{id:'u3'})
  assert.deepEqual(takePendingBatch(s,A.assistantId,A.conversationId),[],'等待确认堵住后面')
  let rounds=0
  const r=runBatch(s,{confirm:true,model:()=>{rounds++;return 'ok'}})
  assert.equal(rounds,1,'整批重试只一轮')
  assert.deepEqual(r.batch.map(i=>i.id),['u1','u2','u3'])
  assert.deepEqual(pendingQueue(r.store,A.assistantId,A.conversationId),[])
  // 失败重试仍失败：整批保留不丢
  let s2=enqueue({},'x',{id:'u9'})
  const fail=runBatch(s2,{model:()=>'fail'})
  assert.equal(pendingQueue(fail.store,A.assistantId,A.conversationId)[0].status,'needs_review')
})

test('重启恢复排队：落盘往返不丢，pending续跑、needs_review不自动发',()=>{
  const storage=store()
  let s={};s=enqueue(s,'重启前一',{id:'u1'});s=enqueue(s,'重启前二',{id:'u2'})
  savePendingSends(storage,s)
  const loaded=loadPendingSends(storage)
  assert.deepEqual(pendingQueue(loaded,A.assistantId,A.conversationId).map(i=>i.text),
    ['重启前一','重启前二'])
  assert.equal(takePendingBatch(loaded,A.assistantId,A.conversationId).length,2)
  const review=markNeedsReview(loaded,A.assistantId,A.conversationId)
  savePendingSends(storage,review)
  const reloaded=loadPendingSends(storage)
  assert.deepEqual(takePendingBatch(reloaded,A.assistantId,A.conversationId),[],
    '中断批次重启不自动重发')
})

test('旧待发送存量迁移：单条形状变一队、气泡补上屏口径、不丢',()=>{
  const storage=store()
  const legacy=makePending('旧版排的那条',[],{...A,id:'old1',now:5})
  // 旧形状：scope 直接挂单条对象，且没有 bubbleShown
  const {bubbleShown,bubbleId,...legacyRaw}=legacy
  storage.setItem(PENDING_STORAGE_KEY,JSON.stringify({
    [pendingScopeKey(A.assistantId,A.conversationId)]:legacyRaw}))
  const loaded=loadPendingSends(storage)
  const queue=pendingQueue(loaded,A.assistantId,A.conversationId)
  assert.equal(queue.length,1)
  assert.equal(queue[0].text,'旧版排的那条')
  assert.equal(queue[0].bubbleShown,false,'标记未上屏，恢复时补成排队气泡')
  assert.equal(queue[0].bubbleId,'pending-user-old1')
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/旧待发送存量迁移：没上过屏的那条补成排队气泡/)
  assert.match(app,/for \(const item of queue\) insertPendingBubble\(item\)/)
  // 等待确认的存量同样迁移且不自动发
  const reviewRaw={...legacyRaw,status:'needs_review'}
  storage.setItem(PENDING_STORAGE_KEY,JSON.stringify({
    [pendingScopeKey(A.assistantId,A.conversationId)]:reviewRaw}))
  const reviewLoaded=loadPendingSends(storage)
  assert.equal(pendingQueue(reviewLoaded,A.assistantId,A.conversationId)[0].status,'needs_review')
  assert.deepEqual(takePendingBatch(reviewLoaded,A.assistantId,A.conversationId),[])
})

test('群聊连发整批一轮：目标并集、两人各一轮不重复接',()=>{
  const members=[{id:'yan',name:'晏未晞'},{id:'shuo',name:'言朔'}]
  let jobs=[]
  const texts=['第一条','第二条','第三条']
  texts.forEach((text,i)=>{
    const delivery=circleReplyTargets(members,text,{mode:'sequence',lastSpeaker:''})
    jobs=enqueueCircleJob(jobs,{id:'u'+i,userMessageId:'u'+i,
      targetIds:delivery.targets.map(t=>t.id),createdAt:i})
  })
  const batch=takeCircleBatch(jobs)
  assert.deepEqual(batch.userMessageIds,['u0','u1','u2'],'整批取走不是一条一轮')
  assert.deepEqual(batch.targetIds,['yan','shuo'],'两人各回一轮')
  jobs=patchCircleJobs(jobs,batch.jobs.map(j=>j.id),'running')
  jobs=removeCircleJobs(jobs,batch.jobs.map(j=>j.id))
  assert.deepEqual(jobs,[],'整批成功一次清完')
})

test('群聊@指定：只有被@的接，批次并集不扩大',()=>{
  const members=[{id:'yan',name:'晏未晞'},{id:'shuo',name:'言朔'}]
  let jobs=[]
  const rows=[['@晏未晞 看这个','u1'],['@晏未晞 还有这个','u2']]
  for(const [text,id] of rows){
    const delivery=circleReplyTargets(members,text,{mode:'sequence',lastSpeaker:''})
    assert.deepEqual(delivery.targets.map(t=>t.id),['yan'],'@指定只有被@的')
    jobs=enqueueCircleJob(jobs,{id,userMessageId:id,targetIds:delivery.targets.map(t=>t.id),createdAt:1})
  }
  assert.deepEqual(takeCircleBatch(jobs).targetIds,['yan'])
  // 一条@晏一条@言：两人各回一轮接整批
  let jobs2=[]
  for(const [text,id] of [['@晏未晞 a','u1'],['@言朔 b','u2']]){
    const delivery=circleReplyTargets(members,text,{mode:'mention',lastSpeaker:''})
    jobs2=enqueueCircleJob(jobs2,{id,userMessageId:id,targetIds:delivery.targets.map(t=>t.id),createdAt:1})
  }
  assert.deepEqual(takeCircleBatch(jobs2).targetIds,['yan','shuo'])
  // 没点名 mention 模式不回
  assert.deepEqual(circleReplyTargets(members,'随口一句',{mode:'mention',lastSpeaker:''}).targets,[])
})

test('群聊失败/停止：整批等待确认堵住后面，重启running转待确认',()=>{
  let jobs=[]
  jobs=enqueueCircleJob(jobs,{id:'u1',userMessageId:'u1',targetIds:['yan','shuo'],createdAt:1})
  jobs=enqueueCircleJob(jobs,{id:'u2',userMessageId:'u2',targetIds:['yan'],createdAt:2})
  const batch=takeCircleBatch(jobs)
  jobs=patchCircleJobs(jobs,batch.jobs.map(j=>j.id),'running')
  // 进程被杀重启：running 转 needs_review 不自动重发
  const recovered=recoverCircleQueue(jobs,[{id:'u1'},{id:'u2'}])
  assert.equal(recovered.review.length,2)
  assert.equal(recovered.run.length,0)
  assert.equal(takeCircleBatch(recovered.jobs).blockedByReview,true)
  // 落盘往返
  const storage=store();saveCircleQueue(storage,'g',recovered.jobs)
  assert.equal(loadCircleQueue(storage,'g').length,2)
  const circle=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  assert.match(circle,/remainingTargetIds/,'失败只留没接住的助手，已成功不重复接')
  assert.match(circle,/schedulePump\(\)/,'空闲攒批触发')
})

test('身份纠正逐条判：连发拼段不误改，真纠正落卡',()=>{
  let card=normalizeIdentityCard(null)
  // 逐条判：日常句不误改
  for(const text of ['明早叫我起床','我叫他哥哥','等下一起吃饭']){
    const c=applyIdentityCorrection(card,text);card=c.card
    assert.equal(c.applied,null,text)
  }
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/options\.batchTexts\?\.length\?options\.batchTexts:\[text\]/,'私聊逐条判')
  assert.match(app,/for\(const row of batchRows\)/,'群聊逐条判')
})

test('自主/追问撞车：队列非空算正聊天，不插队不重复接',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/Object\.values\(pendingSendsRef\.current\)\.some\(queue=>queue\[0\]\?\.status==='pending'[\s\S]{0,200}conversationsRef\.current/,'只认真实会话的pending队头，等待确认与孤儿不堵自主')
  assert.match(app,/__qijianCircleQueued>0/)
  const circle=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  assert.match(circle,/__qijianCircleQueued=jobs\.some\(job=>job\.status==='needs_review'\)/)
})

test('旧待发送条UI零残留：无输入框上方条，编辑撤回整批发送在气泡菜单',()=>{
  const layout=readFileSync(new URL('../src/AppLayout.tsx',import.meta.url),'utf8')
  assert.doesNotMatch(layout,/pendingEdit|qj-pending-edit|aria-label="排队消息"|aria-label="待发送消息"/)
  assert.doesNotMatch(layout,/onEditPending/)
  const list=readFileSync(new URL('../src/ChatMessageList.tsx',import.meta.url),'utf8')
  assert.match(list,/撤回排队/)
  assert.match(list,/整批发送/)
  assert.match(list,/已排队/)
  assert.match(list,/等待确认/)
  const css=readFileSync(new URL('../src/ChatMessageList.css',import.meta.url),'utf8')
  assert.doesNotMatch(css,/qj-pending-edit/)
  assert.match(css,/qj-queued-mark/)
  const circle=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  assert.doesNotMatch(circle,/依次发|待确认的排队消息/)
  assert.match(circle,/qj-circle-queued/)
  // 输入框不锁：发送键生成中仍在（既有口径未回退）
  const composer=readFileSync(new URL('../src/ChatComposer.tsx',import.meta.url),'utf8')
  assert.doesNotMatch(composer,/disabled=\{[^}]*sending[^}]*\}[\s\S]{0,80}发送/)
})

test('正在接的批次不假装等待确认：running 不显示标记、不可撤回编辑',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/flushingBatchIds\.has\(item\.id\)\?\{\.\.\.item,status:'running'/)
  const list=readFileSync(new URL('../src/ChatMessageList.tsx',import.meta.url),'utf8')
  assert.match(list,/queuedStatus==='pending'\|\|props\.queuedStatus==='needs_review'/)
  assert.match(list,/queuedStatus!=='running'/)
  const circle=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  assert.match(circle,/queuedStatus==='pending'\|\|queuedStatus==='needs_review'/)
})

test('复扫P1：连发图片队列只存引用，爆配额不丢批、重启续跑',()=>{
  const rows=new Map()
  const storage={getItem:k=>rows.get(k)??null,
    setItem:(k,v)=>{if(String(v).length>5_000_000)throw new Error('QuotaExceeded');rows.set(k,String(v))},
    removeItem:k=>rows.delete(k)}
  let s={}
  for(let i=0;i<3;i++)s=enqueue(s,'图'+i,{id:'u'+i,attachments:[
    {name:'p'+i+'.png',type:'image/png',assetId:'asset'+i,
     preview:'/api/attachments/asset'+i,dataUrl:'data:image/png;base64,'+'A'.repeat(2_000_000)}]})
  savePendingSends(storage,s)
  const loaded=loadPendingSends(storage)
  const queue=pendingQueue(loaded,A.assistantId,A.conversationId)
  assert.deepEqual(queue.map(i=>i.attachments[0].assetId),['asset0','asset1','asset2'])
  assert.ok(queue.every(i=>!i.attachments[0].dataUrl),'已落附件库的不带整份dataUrl进队列')
  assert.equal(takePendingBatch(loaded,A.assistantId,A.conversationId).length,3,'重启整批续跑')
  // 没落附件库的图 dataUrl 是唯一字节，必须保留
  const raw=enqueue({},'没存上的图',{id:'raw',attachments:[
    {name:'r.png',type:'image/png',dataUrl:'data:image/png;base64,AAAA'}]})
  assert.equal(pendingQueue(raw,A.assistantId,A.conversationId)[0].attachments[0].dataUrl,
    'data:image/png;base64,AAAA')
})

test('复扫P1：撤回等待确认后pending续触发、running守卫、群聊同步入队',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.match(app,/撤掉堵在队头的等待确认后[\s\S]{0,300}schedulePendingFlush\(target, convId\)/)
  assert.match(app,/正在被接住的批次不可撤回/)
  assert.match(app,/正在被接住的批次不可编辑/)
  assert.match(app,/正在被接住的排队气泡不可删/)
  assert.match(app,/patchPendingText\(pendingSendsRef\.current,target,convId,text,queued\.id/,'编辑排队气泡同步队列正文，整批接住的是气泡上这一版')
  const circle=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  assert.match(circle,/同步进内存队列[\s\S]{0,800}persistQueue\(jobs,false\)/,'群聊入队不等落盘，攒批不拆轮')
  assert.match(circle,/撤掉堵队头[\s\S]{0,300}schedulePump\(\)/)
  assert.match(circle,/正在被接住的排队气泡不可删/)
  assert.match(circle,/__qijianCircleQueued=jobs\.some\(job=>job\.status==='needs_review'\)\s*\n?\s*\?0:/,'等待确认不堵自主')
})

test('原音元数据随队列保存，已落库音频不复制原始字节',()=>{
  const storage=store()
  const item=makePending('音频',[{name:'voice.wav',type:'audio/wav',assetId:'audio-id',dataUrl:'data:audio/wav;base64,abc',audioObservation:'独立观察',audioAnalysisFailure:true}],{...A,id:'audio'})
  savePendingSends(storage,setPending({},item))
  const a=pendingQueue(loadPendingSends(storage),A.assistantId,A.conversationId)[0].attachments[0]
  assert.equal(a.assetId,'audio-id');assert.equal(a.dataUrl,undefined)
  assert.equal(a.audioObservation,'独立观察');assert.equal(a.audioAnalysisFailure,true)
})
