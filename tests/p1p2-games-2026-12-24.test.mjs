// P1-1/P1-2/P2-4/P2-5（53c3 复扫）游戏侧故障注入：
// 多游戏合计超 3MB 时各游戏整理出口、UTF-8 字节计量、
// notice 保留与过期、插入序淘汰防时钟回拨、待结算备份恢复/
// 清槽落盘失败/超上限/单调序号。Android 连环回收落盘的真行为
// 测在 RendererRecoveryPolicyTest.java，此处只验接线。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {FISH_KEY,FISH_PENDING_KEY,readFishState,fishStorageNotice,fishSaveError,startFishRound,cancelFishRound,clearFishPack,importFishPack,recordFishMessage,retryFishSettlement,fishPendingSettlements} from '../src/fishpond.mjs'
import {TRAVEL_KEY,readTravelState,clearFinishedTravelTrips,deleteTravelTrip} from '../src/travelGame.mjs'
import {SNACKS_KEY,readSnacksState,snackStorageNotice,startSnackSession,finishSnackSession,clearSnackArchive,deleteSnackArchive} from '../src/snacksGame.mjs'
import {QUESTIONS_KEY,readQuestionsState,deleteQuestionsSession,clearQuestionsPack} from '../src/questionsGame.mjs'
import {TOTAL_GAME_BYTES,utf8ByteLength,otherGameBytes,gameWriteBudget} from '../src/gameQuota.mjs'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope,validateRestoreCoreKeys} from '../src/backups.mjs'

const storage=(entries={})=>{
  const m=new Map(Object.entries(entries))
  return {get length(){return m.size},key:i=>[...m.keys()][i]??null,
    getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}
}
const enc=new TextEncoder()
const bytes=s=>enc.encode(s||'').length
const filler=n=>'x'.repeat(n)
const snackArchive=(i,text='')=>({id:'s'+i,flavor:'mint',label:'薄荷脆糖',players:['a'],startedAt:i*10000000,expiresAt:i*10000000+1800000,
  turns:text?[{id:'t'+i,text:'问',at:i*10000000+1,answers:[{assistantId:'a',text,at:i*10000000+2}],skipped:[]}]:[],
  endedAt:i*10000000+100,endReason:'ended'})
const travelTrip=(i,reply)=>({id:'t'+i,theme:{id:'tea-window',title:'微光小屋',scene:'窗',invitation:'放什么'},
  players:['a'],startedAt:i*1000,finishedAt:i*1000+1,
  turns:Array.from({length:10},(_,j)=>({id:'turn'+i+'-'+j,at:i*1000,observation:'见闻',replies:[{assistantId:'a',text:reply,at:i*1000}],skipped:[]}))})
const doneSession=(i,answer)=>({id:'q'+i,players:['a'],source:'custom',questions:['题？'],
  rounds:[{human:{text:answer,skipped:false,at:i},assistants:[{assistantId:'a',text:answer,skipped:false,at:i}],revealed:true}],
  index:1,startedAt:i})

test('P1-2 多游戏合计超 3MB：四游戏删除/清空/取消出口各自可用且不顺带淘汰',()=>{
  const big='字'.repeat(8000)
  // 旅行：其他三游戏各 1.6MB，旅行自身也超单上限——清空已结束必须能写
  const travel=storage({
    [QUESTIONS_KEY]:filler(1_600_000),[SNACKS_KEY]:filler(1_600_000),[FISH_KEY]:filler(1_600_000),
    [TRAVEL_KEY]:JSON.stringify({version:1,themes:[],activeId:null,
      trips:Array.from({length:7},(_,i)=>travelTrip(6-i,big)),postcards:[]}),
  })
  assert.ok(bytes(travel.getItem(TRAVEL_KEY))>1536*1024,'旅行自身超单游戏上限')
  clearFinishedTravelTrips(travel)
  assert.equal(readTravelState(travel).trips.length,0,'旅行清空已结束可用')
  // 五十问：删一组只删一组，不许因负预算把其余组全淘汰
  const answer='字'.repeat(12000)
  const questions=storage({
    [TRAVEL_KEY]:filler(1_600_000),[SNACKS_KEY]:filler(1_600_000),[FISH_KEY]:filler(1_600_000),
    [QUESTIONS_KEY]:JSON.stringify({version:1,pack:['题'],
      sessions:Array.from({length:23},(_,i)=>doneSession(22-i,answer))}),
  })
  deleteQuestionsSession('q22',questions)
  const qAfter=readQuestionsState(questions)
  assert.equal(qAfter.sessions.length,22,'删一组只少一组，无顺带淘汰')
  assert.ok(qAfter.sessions.some(v=>v.id==='q0'),'最旧组未被顺带淘汰')
  clearQuestionsPack(questions)
  assert.equal(readQuestionsState(questions).pack,null,'清空题包可用')
  // 零食：清空回忆、删单档可用
  const snacks=storage({
    [TRAVEL_KEY]:filler(1_600_000),[QUESTIONS_KEY]:filler(1_600_000),[FISH_KEY]:filler(1_600_000),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,
      archives:Array.from({length:46},(_,i)=>snackArchive(45-i,answer))}),
  })
  deleteSnackArchive('s45',snacks)
  assert.equal(readSnacksState(snacks).archives.length,45,'删单档只少一档')
  clearSnackArchive(snacks)
  assert.equal(readSnacksState(snacks).archives.length,0,'清空回忆可用')
  // 鱼塘：进行中一轮取消、清空词包可用（取消是终局转换，略增也豁免）
  const fish=storage({
    [TRAVEL_KEY]:filler(1_600_000),[QUESTIONS_KEY]:filler(1_600_000),[SNACKS_KEY]:filler(1_600_000),
    [FISH_KEY]:JSON.stringify({version:1,pack:{'浪漫':['月光']},records:[],
      round:{id:'r1',pond:'浪漫',target:'月光',conversationId:'c',players:['a'],startedAt:100}}),
  })
  cancelFishRound(fish,200)
  assert.equal(readFishState(fish).records[0].result,'cancelled','取消本轮可用')
  clearFishPack(fish)
  assert.deepEqual(readFishState(fish).pack,{},'清空词包可用')
  // 空状态可写：其他游戏合计远超 3MB，空游戏清空/开局不被负预算堵死
  const empty=storage({
    [TRAVEL_KEY]:filler(2_000_000),[QUESTIONS_KEY]:filler(2_000_000),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,archives:[]}),
  })
  clearSnackArchive(empty)
  assert.ok(startSnackSession({flavor:'mint',players:['a']},empty,1000).session,'空状态开局可写')
})

test('P2-4 配额按 UTF-8 字节计：中文不再按字符冒充字节',()=>{
  assert.equal(utf8ByteLength('字'),3)
  assert.equal(utf8ByteLength('a字🐟'),1+3+4)
  const s=storage({[TRAVEL_KEY]:'字'.repeat(1000)})
  assert.equal(otherGameBytes(s,SNACKS_KEY),3000,'其他游戏占用按字节')
  // 旅行 90 万字 = 2.7MB 字节（字符数只有 0.9M）：零食开局必须
  // 按字节淘汰到四游戏总和 3MB 内，旧字符口径会误判空间充足。
  const big='字'.repeat(12000)
  const snacks=storage({
    [TRAVEL_KEY]:'字'.repeat(900_000),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,
      archives:Array.from({length:60},(_,i)=>snackArchive(59-i,big))}),
  })
  startSnackSession({flavor:'mint',players:['a']},snacks,10_000_000_000)
  const total=bytes(snacks.getItem(TRAVEL_KEY))+bytes(snacks.getItem(SNACKS_KEY))
  assert.ok(total<=TOTAL_GAME_BYTES,'四游戏总和按字节不超 3MB: '+total)
  assert.ok(readSnacksState(snacks).archives.length<60,'已按字节淘汰')
  assert.match(snackStorageNotice(),/自动整理最旧记录/,'淘汰明示')
})

test('P2-4 notice 不被下一次无淘汰 write 清掉，恢复换数据后不残留过期 notice',()=>{
  const big='字'.repeat(12000)
  const s=storage({
    [TRAVEL_KEY]:filler(2_800_000),
    [SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,
      archives:Array.from({length:60},(_,i)=>snackArchive(59-i,big))}),
  })
  const session=startSnackSession({flavor:'mint',players:['a']},s,10_000_000_000).session
  const evictText=snackStorageNotice()
  assert.match(evictText,/自动整理最旧记录/,'淘汰 notice 已明示')
  finishSnackSession(session.id,s,10_000_100_000)
  assert.equal(snackStorageNotice(),evictText,'下一次无淘汰 write 不清淘汰 notice')
  readSnacksState(s)
  assert.equal(snackStorageNotice(),evictText,'重读自身存档不清 notice')
  // 恢复换数据（外部改写原文）后旧 notice 作废，不残留过期文案
  s.setItem(SNACKS_KEY,JSON.stringify({version:1,labels:{},session:null,archives:[]}))
  readSnacksState(s)
  assert.equal(snackStorageNotice(),'','恢复后过期 notice 已清')
  // 裁剪 notice 同理：读出裁剪后开局 write 不冲掉，外部换数据才清
  const fishRecord=i=>({id:'r'+i,pond:'浪漫',target:'月光',conversationId:'c',players:['a'],startedAt:i,result:'cancelled',finishedAt:i+1})
  const fish=storage({[FISH_KEY]:JSON.stringify({version:1,round:null,pack:{},
    records:Array.from({length:301},(_,i)=>fishRecord(300-i))})})
  readFishState(fish)
  assert.match(fishStorageNotice(),/鱼册 301→300/,'裁剪 notice')
  startFishRound({pond:'浪漫',target:'月光',conversationId:'c',players:['a']},fish,10000)
  assert.match(fishStorageNotice(),/鱼册 301→300/,'无淘汰 write 不清裁剪 notice')
  fish.setItem(FISH_KEY,JSON.stringify({version:1,round:null,records:[],pack:{}}))
  readFishState(fish)
  assert.equal(fishStorageNotice(),'','恢复换数据后裁剪 notice 不残留')
})

test('P2-4 淘汰顺序按插入序：时钟回拨时刚写的记录不被当最旧淘汰',()=>{
  // 数组头最新插入但 finishedAt 最小（时钟回拨），尾最旧插入但
  // finishedAt 最大：淘汰必须先走尾部，保住头部。
  const records=Array.from({length:300},(_,i)=>({
    id:'r'+(299-i),pond:'浪漫',target:'月光',conversationId:'c'.repeat(2000),
    players:['a'],startedAt:i,result:'cancelled',finishedAt:i}))
  const s=storage({[FISH_KEY]:JSON.stringify({version:1,round:null,records,pack:{}})})
  importFishPack('{"浪漫":["月光"]}',s)
  const after=readFishState(s)
  assert.ok(after.records.length<300,'已淘汰到鱼塘上限内')
  assert.equal(after.records[0].id,'r299','最新插入（时间戳最小）保留')
  assert.ok(!after.records.some(r=>r.id==='r0'),'最旧插入（时间戳最大）先淘汰')
})

const quotaStorage=()=>{
  const inner=storage();let failKeys=new Set()
  return {inner,setFailKeys:v=>{failKeys=new Set(v)},
    get length(){return inner.length},key:i=>inner.key(i),getItem:k=>inner.getItem(k),
    removeItem:k=>{if(failKeys.has(k))throw Error('QuotaExceededError');inner.removeItem(k)},
    setItem:(k,v)=>{if(failKeys.has(k))throw Error('QuotaExceededError');inner.setItem(k,v)}}
}

test('P2-5 待结算进聊天备份/恢复清单：恢复同源带回，旧槽不结算幽灵消息',()=>{
  const slot={roundId:'r1',conversationId:'c',assistantId:'a',messageId:'m1',role:'assistant',at:150,seq:0}
  const fishState=JSON.stringify({version:1,pack:{},records:[],
    round:{id:'r1',pond:'浪漫',target:'月光',conversationId:'c',players:['a'],startedAt:100}})
  const source=storage({[FISH_KEY]:fishState,[FISH_PENDING_KEY]:JSON.stringify([slot])})
  const collected=collectBackupLocal(source,'chat')
  assert.equal(collected[FISH_PENDING_KEY],JSON.stringify([slot]),'聊天备份收集待结算槽')
  const restored=localKeysForRestore(makeBackupEnvelope('chat',collected,{}),'chat')
  assert.equal(restored[FISH_PENDING_KEY],JSON.stringify([slot]),'聊天恢复带回待结算槽')
  assert.throws(()=>validateRestoreCoreKeys({[FISH_PENDING_KEY]:'[{"bad":1}]'}),/核心数据损坏/,'坏待结算槽被恢复校验拒绝')
  // 幽灵形态：本机残留同 roundId 旧槽，恢复一份无待结算的聊天
  // 备份后旧槽必须被恢复数据覆盖作废，不能结算不存在的消息。
  const local=storage({[FISH_KEY]:fishState,[FISH_PENDING_KEY]:JSON.stringify([slot])})
  assert.equal(fishPendingSettlements(local).length,1,'恢复前旧槽在')
  const clean=localKeysForRestore(makeBackupEnvelope('chat',
    {[FISH_KEY]:fishState,[FISH_PENDING_KEY]:'[]'},{}),'chat')
  for(const [k,v] of Object.entries(clean))local.setItem(k,v)
  assert.equal(fishPendingSettlements(local).length,0,'恢复后旧槽作废')
  assert.equal(retryFishSettlement(local,200),null,'不结算幽灵消息')
  assert.equal(readFishState(local).records.length,0,'鱼册无幽灵记录')
  assert.equal(readFishState(local).round.id,'r1','本轮仍在进行')
})

test('P2-5 清槽落盘失败不复活：内存为准，落盘旧槽不再合并回来',()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  s.setFailKeys([FISH_KEY])
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m1',role:'assistant',text:'月光'},s,101)
  assert.equal(fishPendingSettlements(s).length,1,'待结算已落盘')
  // 取消本轮：主存档能写，清槽落盘失败
  s.setFailKeys([FISH_PENDING_KEY])
  cancelFishRound(s,102)
  assert.ok(s.inner.getItem(FISH_PENDING_KEY),'落盘旧槽仍在（清槽失败注入）')
  assert.equal(fishPendingSettlements(s).length,0,'清槽不因落盘失败复活')
  assert.equal(retryFishSettlement(s,103),null,'重试不误结算已取消轮次')
  assert.equal(readFishState(s).records[0].result,'cancelled')
  // 条件恢复后下一次清槽真正落盘
  s.setFailKeys([])
  startFishRound({pond:'浪漫',target:'雨滴',conversationId:'c1',players:['a']},s,200)
  assert.equal(s.inner.getItem(FISH_PENDING_KEY),null,'恢复后旧槽真正清掉')
})

test('P2-5 待结算超 50 不顶掉先到者，明示且本轮可恢复',()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  const seeded=Array.from({length:50},(_,i)=>({roundId:'old'+i,conversationId:'c1',assistantId:'a',
    messageId:'m'+i,role:'assistant',at:50+i,seq:i}))
  s.inner.setItem(FISH_PENDING_KEY,JSON.stringify(seeded))
  s.setFailKeys([FISH_KEY])
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'new',role:'assistant',text:'月光'},s,101)
  const pending=fishPendingSettlements(s)
  assert.equal(pending.length,50,'不超上限')
  assert.equal(pending[0].messageId,'m0','先到者未被顶掉')
  assert.ok(!pending.some(v=>v.messageId==='new'),'本次未记入')
  assert.match(fishSaveError(),/已达上限 50 条.*未顶掉先到者/,'明示')
  // 可恢复：重试清掉陈旧槽后本轮仍在，后续说词正常结算
  s.setFailKeys([])
  retryFishSettlement(s,102)
  assert.equal(fishPendingSettlements(s).length,0,'陈旧槽清掉')
  const settled=recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m2',role:'assistant',text:'月光'},s,103)
  assert.equal(settled?.result,'caught','本轮后续说词正常结算')
})

test('P2-5 待结算按单调序号结算：时钟回拨不改变先到者',()=>{
  const s=quotaStorage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a','b']},s,100).round
  s.setFailKeys([FISH_KEY])
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'u1',role:'user',text:'月光'},s,5000)
  recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'b',messageId:'m2',role:'assistant',text:'月光'},s,1000)
  assert.deepEqual(fishPendingSettlements(s).map(v=>v.messageId),['u1','m2'],'插入序不看时间戳')
  s.setFailKeys([])
  const settled=retryFishSettlement(s,6000)
  assert.equal(settled?.result,'escaped','先插入者（用户）结算')
  assert.equal(settled?.messageId,'u1')
})

test('P2-5 说词时刻早于本轮开始的槽作废，不误结算',()=>{
  const s=storage({
    [FISH_KEY]:JSON.stringify({version:1,pack:{},records:[],
      round:{id:'r1',pond:'浪漫',target:'月光',conversationId:'c',players:['a'],startedAt:1000}}),
    [FISH_PENDING_KEY]:JSON.stringify([{roundId:'r1',conversationId:'c',assistantId:'a',messageId:'ghost',role:'assistant',at:10,seq:0}]),
  })
  assert.equal(retryFishSettlement(s,2000),null)
  assert.equal(fishPendingSettlements(s).length,0,'幽灵槽作废')
  assert.equal(readFishState(s).round.id,'r1','本轮不受影响')
})

test('P1-1 Android 接线：连击/上次重建时刻落盘、健康清零、超限对话框',()=>{
  const activity=readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/MainActivity.java',import.meta.url),'utf8')
  assert.match(activity,/RENDERER_RECLAIM_STREAK_KEY = "reclaimStreak"/)
  assert.match(activity,/RENDERER_LAST_RECOVERY_KEY = "lastRecoveryAt"/)
  assert.doesNotMatch(activity,/private long\[\] rendererReclaimStreak =/,'连击不得是实例字段')
  assert.doesNotMatch(activity,/private long lastRendererRecoveryAt =/,'上次重建时刻不得是实例字段')
  assert.match(activity,/persistReclaimState\(RendererRecoveryPolicy\.reclaimStreakNext\(/,'回收即落盘连击')
  assert.match(activity,/persistReclaimState\(rendererReclaimStreak\(\), System\.currentTimeMillis\(\)\);\s*recreate\(\)/,'先落盘重建时刻再 recreate')
  assert.match(activity,/scheduleHealthyReclaimClear\(\)/,'健康运行清零')
  assert.match(activity,/NativeRecoveryDialog\.show\(this,\s*"栖间页面需要重开"/,'超限进主题恢复对话框')
  assert.doesNotMatch(activity,/AlertDialog\.Builder/,'恢复对话框不得是裸 AlertDialog 白框')
  // 预算函数口径：收缩写豁免、空状态下限
  const s=storage({[TRAVEL_KEY]:filler(4_000_000),[SNACKS_KEY]:'x'.repeat(100)})
  assert.equal(gameWriteBudget(s,SNACKS_KEY,1536*1024,50,false),Infinity,'不增大写豁免总预算')
  assert.equal(gameWriteBudget(s,SNACKS_KEY,1536*1024,200,true),Infinity,'终局转换容差内豁免')
  assert.ok(gameWriteBudget(s,SNACKS_KEY,1536*1024,100000,false)>=1024,'增长写预算不低于空状态下限')
})

test('正常新命中不能抢掉存储故障时先到的结算（双向）',()=>{
  for(const firstRole of ['user','assistant']){
    const s=quotaStorage()
    const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a','b']},s,100).round
    const event=(role,messageId,assistantId)=>({roundId:round.id,conversationId:'c1',assistantId,role,messageId,text:'月光'})
    s.setFailKeys([FISH_KEY])
    assert.equal(recordFishMessage(event(firstRole,'first','a'),s,101),null)
    assert.deepEqual(fishPendingSettlements(s).map(x=>x.messageId),['first'])
    s.setFailKeys([])
    const record=recordFishMessage(event(firstRole==='user'?'assistant':'user','later','b'),s,102)
    assert.equal(record?.messageId,'first')
    assert.equal(record?.result,firstRole==='user'?'escaped':'caught')
    assert.deepEqual(readFishState(s).records.map(r=>r.messageId),['first'])
    assert.equal(fishPendingSettlements(s).length,0)
  }
})
