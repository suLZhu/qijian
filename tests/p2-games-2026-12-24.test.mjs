// P2-1/2/3 游戏故障注入：存量超上限裁剪、四游戏总预算淘汰、
// 鱼塘待结算落盘多槽。每条注入超限/配额失败/重启再断言可恢复。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {FISH_KEY,FISH_PENDING_KEY,readFishState,validFishState,fishStorageNotice,startFishRound,cancelFishRound,recordFishMessage,retryFishSettlement,fishPendingSettlements,importFishPack} from '../src/fishpond.mjs'
import {TRAVEL_KEY,readTravelState,validTravelState,travelStorageNotice,startTravel,deleteTravelTrip,clearTravelThemes,addTravelTurn} from '../src/travelGame.mjs'
import {SNACKS_KEY,readSnacksState,validSnacksState,snackStorageNotice,startSnackSession,clearSnackArchive,deleteSnackArchive,appendSnackTurn} from '../src/snacksGame.mjs'
import {QUESTIONS_KEY,readQuestionsState,validQuestionsState,questionsStorageNotice,clearQuestionsPack,submitQuestionsHuman} from '../src/questionsGame.mjs'
import {GAME_STORAGE_KEYS,TOTAL_GAME_BYTES} from '../src/gameQuota.mjs'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope,validateRestoreCoreKeys} from '../src/backups.mjs'

const storage=(entries={})=>{
  const m=new Map(Object.entries(entries))
  return {get length(){return m.size},key:i=>[...m.keys()][i]??null,
    getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}
}
const src=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8')
const fishRecord=i=>({id:'r'+i,pond:'浪漫',target:'月光',conversationId:'c',players:['a'],startedAt:i,result:'cancelled',finishedAt:i+1})
const snackArchive=(i,text='')=>({id:'s'+i,flavor:'mint',label:'薄荷脆糖',players:['a'],startedAt:i*10000000,expiresAt:i*10000000+1800000,
  turns:text?[{id:'t'+i,text:'问',at:i*10000000+1,answers:[{assistantId:'a',text,at:i*10000000+2}],skipped:[]}]:[],
  endedAt:i*10000000+100,endReason:'ended'})
const travelTrip=(i,turns=1,reply='回信',finished=true)=>({id:'t'+i,theme:{id:'tea-window',title:'微光小屋',scene:'窗',invitation:'放什么'},
  players:['a'],startedAt:i*1000,finishedAt:finished?i*1000+1:null,
  turns:Array.from({length:turns},(_,j)=>({id:'turn'+i+'-'+j,at:i*1000,observation:'见闻',replies:[{assistantId:'a',text:reply,at:i*1000}],skipped:[]}))})

test('P2-1 鱼册 301 条读侧裁剪保留最近，不判损坏，开始/取消可用',()=>{
  const raw=JSON.stringify({version:1,round:null,records:Array.from({length:301},(_,i)=>fishRecord(300-i)),pack:{}})
  assert.equal(validFishState(JSON.parse(raw)),true,'301 条不再判损坏')
  const s=storage({[FISH_KEY]:raw})
  const state=readFishState(s)
  assert.equal(state.records.length,300)
  assert.equal(state.records[0].id,'r300','保留最近')
  assert.ok(!state.records.some(r=>r.id==='r0'),'最旧被裁剪')
  assert.match(fishStorageNotice(),/保留最近.*鱼册 301→300/,'裁剪明示')
  startFishRound({pond:'浪漫',target:'月光',conversationId:'c',players:['a']},s,10000)
  cancelFishRound(s,10001)
  assert.ok(JSON.parse(s.getItem(FISH_KEY)).records.length<=300,'下次保存落盘已裁剪')
  // 真损坏仍判损坏：条目形状坏、超过 10 倍上限
  const bad=storage({[FISH_KEY]:JSON.stringify({version:1,round:null,records:[{...fishRecord(1),result:'nope'}],pack:{}})})
  assert.throws(()=>readFishState(bad),/格式异常/)
  assert.equal(validFishState({version:1,round:null,records:Array.from({length:3001},(_,i)=>fishRecord(i)),pack:{}}),false,'超 10 倍仍拒')
})

test('P2-1 零食回忆 61 档读侧裁剪，清空/开局可用',()=>{
  const raw=JSON.stringify({version:1,labels:{},session:null,archives:Array.from({length:61},(_,i)=>snackArchive(60-i))})
  assert.equal(validSnacksState(JSON.parse(raw)),true)
  const s=storage({[SNACKS_KEY]:raw})
  const state=readSnacksState(s)
  assert.equal(state.archives.length,60)
  assert.equal(state.archives[0].id,'s60','保留最近')
  assert.match(snackStorageNotice(),/保留最近.*小铺回忆 61→60/,'裁剪明示')
  const session=startSnackSession({flavor:'mint',players:['a']},s,10_000_000_000).session
  assert.ok(session.id,'裁剪后能开局')
  assert.ok(JSON.parse(s.getItem(SNACKS_KEY)).archives.length<=60,'落盘已裁剪')
  clearSnackArchive(s)
  assert.equal(readSnacksState(s).archives.length,0,'清空可用')
  assert.equal(validSnacksState({version:1,labels:{},session:null,archives:Array.from({length:601},(_,i)=>snackArchive(i))}),false,'超 10 倍仍拒')
})

test('P2-1 明信片 3001 张读侧裁剪，旅程 121 趟保留进行中，孤儿卡整理',()=>{
  const trips=Array.from({length:120},(_,i)=>travelTrip(i,26))
  const cards=[];let n=0
  for(const t of trips)for(const turn of t.turns)if(n<3001)cards.push({id:'c'+n,tripId:t.id,turnId:turn.id,at:n++})
  const raw=JSON.stringify({version:1,themes:[],activeId:null,trips,postcards:cards.slice().reverse()})
  assert.equal(validTravelState(JSON.parse(raw)),true,'3001 张不再判损坏')
  const s=storage({[TRAVEL_KEY]:raw})
  const state=readTravelState(s)
  assert.equal(state.postcards.length,3000)
  assert.equal(state.postcards[0].id,'c3000','保留最近')
  assert.match(travelStorageNotice(),/保留最近.*明信片 3001→3000/,'裁剪明示')
  deleteTravelTrip('t0',s)
  assert.ok(startTravel({themeId:'tea-window',players:['a']},s,999999).activeId,'整理后能出发')
  assert.ok(JSON.parse(s.getItem(TRAVEL_KEY)).postcards.length<=3000,'落盘已裁剪')
  // 121 趟含一趟进行中（最旧）：裁剪保留进行中 + 最近已结束，孤儿明信片整理掉不判损坏
  const many=[travelTrip(0,1,'回信',false),...Array.from({length:120},(_,i)=>travelTrip(120-i))]
  const s2=storage({[TRAVEL_KEY]:JSON.stringify({version:1,themes:[],activeId:'t0',trips:many,
    postcards:[{id:'orphan',tripId:'t1',turnId:'turn1-0',at:1},{id:'ok',tripId:'t120',turnId:'turn120-0',at:2}]})})
  const trimmed=readTravelState(s2)
  assert.equal(trimmed.trips.length,120)
  assert.ok(trimmed.trips.some(t=>t.id==='t0'),'进行中旅程必留')
  assert.ok(!trimmed.trips.some(t=>t.id==='t1'),'最旧已结束被裁剪')
  assert.deepEqual(trimmed.postcards.map(c=>c.id),['ok'],'裁剪造成的孤儿明信片整理掉')
  assert.equal(validTravelState({...trimmed,postcards:[{id:'fake',tripId:'gone',turnId:'x',at:1}]}),false,'无裁剪的孤儿/伪造明信片仍判损坏')
  assert.match(travelStorageNotice(),/旅行册 121→120/)
})

test('P2-1 五十问 101 组裁剪保留未完成，题包 101 题裁剪',()=>{
  const session=(i,done)=>({id:'q'+i,players:['a'],source:'custom',questions:['题？'],
    rounds:[done?{human:{text:'答',skipped:false,at:i},assistants:[{assistantId:'a',text:'答',skipped:false,at:i}],revealed:true}
      :{human:null,assistants:[],revealed:false}],index:done?1:0,startedAt:i})
  const raw=JSON.stringify({version:1,pack:Array.from({length:101},(_,i)=>'题'+i),
    sessions:[session(0,false),...Array.from({length:100},(_,i)=>session(100-i,true))]})
  assert.equal(validQuestionsState(JSON.parse(raw)),true)
  const s=storage({[QUESTIONS_KEY]:raw})
  const state=readQuestionsState(s)
  assert.equal(state.sessions.length,100)
  assert.ok(state.sessions.some(v=>v.id==='q0'),'未完成组必留')
  assert.ok(!state.sessions.some(v=>v.id==='q1'),'最旧已结束被裁剪')
  assert.equal(state.pack.length,100)
  assert.match(questionsStorageNotice(),/保留最近.*问答册 101→100/,'裁剪明示')
})

test('P2-1 备份 verify/restore/收集与读侧同口径，超限存量可备份可恢复',()=>{
  const trips=Array.from({length:120},(_,i)=>travelTrip(i,26))
  const cards=[];let n=0
  for(const t of trips)for(const turn of t.turns)if(n<3001)cards.push({id:'c'+n,tripId:t.id,turnId:turn.id,at:n++})
  const local={
    [FISH_KEY]:JSON.stringify({version:1,round:null,records:Array.from({length:301},(_,i)=>fishRecord(300-i)),pack:{}}),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,archives:Array.from({length:61},(_,i)=>snackArchive(60-i))}),
    [TRAVEL_KEY]:JSON.stringify({version:1,themes:[],activeId:null,trips,postcards:cards.slice().reverse()}),
  }
  // 自动备份 verify 与恢复共用 validateRestoreCoreKeys：超限不再判 corrupt
  assert.equal(validateRestoreCoreKeys(local),true)
  const envelope=makeBackupEnvelope('chat',local,{})
  const restored=localKeysForRestore(envelope,'chat')
  const s=storage(restored)
  assert.equal(readFishState(s).records.length,300,'恢复后读侧裁剪')
  assert.equal(readSnacksState(s).archives.length,60)
  assert.equal(readTravelState(s).postcards.length,3000)
  // 本机存量超限时收集备份同样通过校验（自动备份能产生新份）
  const collected=collectBackupLocal(storage(local),'chat')
  assert.equal(validateRestoreCoreKeys(collected),true)
  // 真损坏仍被恢复校验拒绝
  assert.throws(()=>validateRestoreCoreKeys({[FISH_KEY]:JSON.stringify({version:1,round:null,records:[{bad:1}],pack:{}})}),/核心数据损坏/)
})

test('P2-2 四游戏总预算：零食写入按总和淘汰最旧回忆，保留最近并明示',()=>{
  assert.deepEqual(GAME_STORAGE_KEYS,[FISH_KEY,FISH_PENDING_KEY,TRAVEL_KEY,QUESTIONS_KEY,SNACKS_KEY],'配额键与游戏键一致')
  const big='字'.repeat(12000)
  const s=storage({
    [TRAVEL_KEY]:'x'.repeat(2_800_000),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,archives:Array.from({length:60},(_,i)=>snackArchive(59-i,big))}),
  })
  startSnackSession({flavor:'mint',players:['a']},s,10_000_000_000)
  const after=readSnacksState(s)
  const enc=new TextEncoder()
  const total=enc.encode(s.getItem(TRAVEL_KEY)||'').length+enc.encode(s.getItem(SNACKS_KEY)||'').length
  assert.ok(total<=TOTAL_GAME_BYTES,'四游戏总和不超总预算(UTF-8字节): '+total)
  assert.ok(after.archives.length<60,'最旧回忆被淘汰')
  assert.equal(after.archives[0].id,'s59','保留最近')
  assert.ok(!after.archives.some(a=>a.id==='s0'),'最旧先走')
  assert.match(snackStorageNotice(),/保留最近.*小铺回忆最旧/,'淘汰明示')
})

test('P2-2 旅行/五十问字节淘汰：只淘汰最旧已结束，进行中/未完成必留',()=>{
  const big='字'.repeat(8000)
  const trips=[travelTrip(0,1,'回信',false),...Array.from({length:25},(_,i)=>travelTrip(25-i,10,big))]
  const cards=trips.slice(1).map(t=>({id:'c'+t.id,tripId:t.id,turnId:t.turns[0].id,at:1}))
  const s=storage({[TRAVEL_KEY]:JSON.stringify({version:1,themes:[],activeId:'t0',trips,postcards:cards.slice().reverse()})})
  assert.ok(new TextEncoder().encode(s.getItem(TRAVEL_KEY)).length>1536*1024,'注入超单游戏上限(UTF-8字节)')
  addTravelTurn('t0','新见闻',s,999999)
  const after=readTravelState(s)
  assert.ok(new TextEncoder().encode(s.getItem(TRAVEL_KEY)).length<=1536*1024,'淘汰到上限内(UTF-8字节)')
  assert.ok(after.trips.some(t=>t.id==='t0'),'进行中旅程必留')
  assert.ok(!after.trips.some(t=>t.id==='t1'),'最旧已结束先淘汰')
  assert.ok(after.trips.some(t=>t.id==='t25'),'保留最近')
  assert.ok(after.postcards.every(c=>after.trips.some(t=>t.id===c.tripId)),'明信片连带淘汰无孤儿')
  assert.match(travelStorageNotice(),/保留最近.*已结束旅程最旧/,'淘汰明示')

  const answer='字'.repeat(12000)
  const done=i=>({id:'q'+i,players:['a'],source:'custom',questions:['题？'],
    rounds:[{human:{text:answer,skipped:false,at:i},assistants:[{assistantId:'a',text:answer,skipped:false,at:i}],revealed:true}],
    index:1,startedAt:i})
  const open={id:'q-open',players:['a'],source:'custom',questions:['题？'],
    rounds:[{human:null,assistants:[],revealed:false}],index:0,startedAt:0}
  const qs=storage({[QUESTIONS_KEY]:JSON.stringify({version:1,pack:['题'],sessions:[open,...Array.from({length:80},(_,i)=>done(80-i))]})})
  assert.ok(new TextEncoder().encode(qs.getItem(QUESTIONS_KEY)).length>1536*1024)
  submitQuestionsHuman('q-open',0,{text:'答'},qs,999)
  const qAfter=readQuestionsState(qs)
  assert.ok(new TextEncoder().encode(qs.getItem(QUESTIONS_KEY)).length<=1536*1024,'淘汰到上限内(UTF-8字节)')
  assert.ok(qAfter.sessions.some(v=>v.id==='q-open'),'未完成组必留')
  assert.ok(!qAfter.sessions.some(v=>v.id==='q1'),'最旧已结束先淘汰')
  assert.ok(qAfter.sessions.some(v=>v.id==='q80'),'保留最近')
  assert.match(questionsStorageNotice(),/保留最近.*已结束问答最旧/,'淘汰明示')
})

test('P2-2 鱼塘字节淘汰最旧鱼册；总预算满且无可淘汰时明示报错保原文',()=>{
  const records=Array.from({length:300},(_,i)=>({...fishRecord(299-i),conversationId:'c'.repeat(2000)}))
  const s=storage({[FISH_KEY]:JSON.stringify({version:1,round:null,records,pack:{}})})
  importFishPack('{"浪漫":["月光"]}',s)
  const after=readFishState(s)
  assert.ok(s.getItem(FISH_KEY).length<=256*1024,'淘汰到鱼塘上限内')
  assert.ok(after.records.length<300&&after.records[0].id==='r299','保留最近')
  assert.match(fishStorageNotice(),/保留最近.*鱼册最旧/,'淘汰明示')

  const bigSession={id:'live',flavor:'mint',label:'薄荷脆糖',players:['a'],startedAt:0,expiresAt:1800000,
    turns:[{id:'t',text:'字'.repeat(12000),at:1,answers:[{assistantId:'a',text:'字'.repeat(12000),at:2}],skipped:[]}]}
  const full=storage({[TRAVEL_KEY]:'x'.repeat(TOTAL_GAME_BYTES+1000),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:bigSession,archives:[]})})
  const before=full.getItem(SNACKS_KEY)
  assert.throws(()=>appendSnackTurn('live','再聊一句',full,1000),/四游戏总预算已满.*整理其他游戏/)
  assert.equal(full.getItem(SNACKS_KEY),before,'失败不覆盖原文')
})

const quotaStorage=()=>{
  const inner=storage();let fail=false
  return {inner,setFail:v=>{fail=v},get length(){return inner.length},key:i=>inner.key(i),
    getItem:k=>inner.getItem(k),removeItem:k=>inner.removeItem(k),
    setItem:(k,v)=>{if(fail)throw Error('QuotaExceededError');inner.setItem(k,v)}}
}

test('P2-3 两次结算失败多槽落盘互不覆盖，先到者结算',()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a','b']},s,100).round
  s.setFail(true)
  // 用户先说出（应溜走）、助手后说出（应钓到）：两次保存都失败
  assert.equal(recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'u1',role:'user',text:'今晚月光真好'},s,101),null)
  assert.equal(recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'b',messageId:'m2',role:'assistant',text:'月光落在窗台'},s,102),null)
  s.setFail(false)
  // 配额恢复后下一条无关写入把待结算落盘（词包导入不许清掉待结算）
  importFishPack('{"浪漫":["雨滴"]}',s)
  assert.equal(fishPendingSettlements(s).length,2,'两次失败都在')
  const persisted=JSON.parse(s.inner.getItem(FISH_PENDING_KEY))
  assert.deepEqual(persisted.map(v=>v.messageId),['u1','m2'],'多槽落盘')
  assert.ok(!s.inner.getItem(FISH_PENDING_KEY).includes('今晚'),'待结算不复制聊天原文')
  const settled=retryFishSettlement(s,103)
  assert.equal(settled?.result,'escaped','先到者（用户）结算')
  assert.equal(settled?.messageId,'u1')
  assert.equal(fishPendingSettlements(s).length,0,'本轮其余待结算作废')
  assert.equal(s.inner.getItem(FISH_PENDING_KEY),null,'落盘槽清空')
  assert.equal(readFishState(s).records.length,1)
})

test('P2-3 助手先失败、用户后失败：重试按助手钓到结算',()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  s.setFail(true)
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m1',role:'assistant',text:'月光'},s,101)
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'u2',role:'user',text:'月光'},s,102)
  s.setFail(false)
  assert.equal(fishPendingSettlements(s).length,2)
  const settled=retryFishSettlement(s,103)
  assert.equal(settled?.result,'caught')
  assert.equal(settled?.winner,'a')
  assert.equal(settled?.finishedAt,101,'保留原说词时间')
  assert.equal(fishPendingSettlements(s).length,0)
})

test('P2-3 重启恢复：新模块实例从落盘槽恢复待结算并结算',async()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'幻想',target:'星尘',conversationId:'c9',players:['a']},s,100).round
  // 只让鱼塘主存档写失败、待结算槽能落盘，模拟配额临界
  const inner=s.inner
  const partial={get length(){return inner.length},key:i=>inner.key(i),getItem:k=>inner.getItem(k),
    removeItem:k=>inner.removeItem(k),
    setItem:(k,v)=>{if(k===FISH_KEY)throw Error('QuotaExceededError');inner.setItem(k,v)}}
  assert.equal(recordFishMessage({roundId:round.id,conversationId:'c9',assistantId:'a',messageId:'m1',role:'assistant',text:'星尘落下来'},partial,101),null)
  assert.equal(JSON.parse(inner.getItem(FISH_PENDING_KEY)).length,1,'待结算已落盘')
  const fresh=await import('../src/fishpond.mjs?restart=p2-3')
  assert.equal(fresh.fishPendingSettlements(inner).length,1,'重启后恢复待结算')
  const settled=fresh.retryFishSettlement(inner,102)
  assert.equal(settled?.result,'caught','重启后重试结算成功')
  assert.equal(fresh.fishPendingSettlements(inner).length,0)
  assert.equal(fresh.readFishState(inner).records.length,1)
})

test('P2-3 待结算落盘也失败时内存保留；取消本轮清槽；陈旧槽自动作废',()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  s.setFail(true)
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m1',role:'assistant',text:'月光'},s,101)
  assert.equal(fishPendingSettlements(s).length,1,'落盘失败内存槽保留')
  s.setFail(false)
  cancelFishRound(s,102)
  assert.equal(fishPendingSettlements(s).length,0,'取消本轮清待结算')
  assert.equal(readFishState(s).records[0].result,'cancelled')
  // 陈旧槽：失败后本轮被外部结束，重试作废不误结算
  const round2=startFishRound({pond:'浪漫',target:'雨滴',conversationId:'c1',players:['a']},s,200).round
  s.setFail(true)
  recordFishMessage({roundId:round2.id,conversationId:'c1',assistantId:'a',messageId:'m9',role:'assistant',text:'雨滴'},s,201)
  s.setFail(false)
  const state=readFishState(s)
  s.inner.setItem(FISH_KEY,JSON.stringify({...state,round:null}))
  assert.equal(retryFishSettlement(s,202),null,'陈旧待结算不误结算')
  assert.equal(fishPendingSettlements(s).length,0,'陈旧槽作废')
})

test('P2 UI 明示接线：裁剪/淘汰提示、保留最近、待结算计数与重启自动重试',()=>{
  assert.match(src('GameHouse.tsx'),/fishStorageNotice\(\)/)
  assert.match(src('GameHouse.tsx'),/fishPendingSettlements\(\)\.length.*待结算|待结算.*fishPendingSettlements/)
  assert.match(src('GameHouse.tsx'),/重启后待结算从落盘恢复/)
  assert.match(src('GameHouse.tsx'),/四款游戏共用存档预算/)
  assert.match(src('TravelGame.tsx'),/travelStorageNotice\(\)/)
  assert.match(src('TravelGame.tsx'),/保留最近的旅程与明信片/)
  assert.match(src('SnacksGame.tsx'),/snackStorageNotice\(\)/)
  assert.match(src('QuestionsGame.tsx'),/questionsStorageNotice\(\)/)
  assert.match(src('QuestionsGame.tsx'),/保留最近 100 组/)
  for(const file of ['GameHouse.tsx','TravelGame.tsx','SnacksGame.tsx','QuestionsGame.tsx']){
    assert.doesNotMatch(src(file),/<svg/,file+' 无 inline svg')
    assert.doesNotMatch(src(file),/<select/,file+' 无原生 select')
  }
})
