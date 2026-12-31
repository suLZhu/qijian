// scan77 游戏片故障注入：P1-5..10 + 游戏 P2。每条都注入失败/边界再断言可恢复。
import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {FISH_KEY,MAX_FISH_RECORDS,readFishState,validFishState,startFishRound,cancelFishRound,recordFishMessage,retryFishSettlement,fishPendingSettlement,fishSaveError,importFishPack,clearFishPack,matchFishWord} from '../src/fishpond.mjs'
import {TRAVEL_KEY,readTravelState,startTravel,addTravelTurn,saveTravelReply,collectTravelPostcard,finishTravel,deleteTravelTrip,deleteTravelPostcard,clearFinishedTravelTrips,importTravelThemes,clearTravelThemes} from '../src/travelGame.mjs'
import {SNACKS_KEY,MAX_SNACK_ARCHIVES,validSnacksState,readSnacksState,startSnackSession,appendSnackTurn,requestSnackReply,finishSnackSession,deleteSnackArchive,importSnackLabels} from '../src/snacksGame.mjs'
import {readQuestionsState,startQuestionsSession,submitQuestionsHuman,askQuestionsAssistant,skipQuestionsAssistant,revealQuestions,advanceQuestions,importQuestionsPack,clearQuestionsPack} from '../src/questionsGame.mjs'
import {noThinkingParams} from '../src/auxiliaryModel.mjs'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope} from '../src/backups.mjs'
import {categoryOfLocalKey} from '../src/backupPlan.mjs'
import {acquireRestoreWriteGate} from '../src/restoreWriteGate.mjs'

const storage=(entries={})=>{
  const m=new Map(Object.entries(entries))
  return {get length(){return m.size},key:i=>[...m.keys()][i]??null,
    getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)}
}
const src=name=>readFileSync(new URL('../src/'+name,import.meta.url),'utf8')

test('P1-5 旅行册满 120 趟可删旧旅程整理，不再死局',()=>{
  const s=storage()
  // 直接注入满册存档（120 趟已结束 + 明信片引用）
  const trip=i=>({id:'t'+i,theme:{id:'tea-window',title:'微光小屋',scene:'窗',invitation:'放什么'},players:['a'],startedAt:i,finishedAt:i+1,
    turns:[{id:'turn'+i,at:i,observation:'见闻',replies:[{assistantId:'a',text:'回信',at:i}],skipped:[]}]})
  const full={version:1,themes:[],activeId:null,trips:Array.from({length:120},(_,i)=>trip(i)),
    postcards:[{id:'c0',tripId:'t0',turnId:'turn0',at:1}]}
  s.setItem(TRAVEL_KEY,JSON.stringify(full))
  assert.throws(()=>startTravel({themeId:'tea-window',players:['a']},s,1000),/删除旧旅程整理/)
  deleteTravelTrip('t0',s)
  const after=readTravelState(s)
  assert.equal(after.trips.length,119)
  assert.equal(after.postcards.length,0,'删旅程连带删其明信片')
  const started=startTravel({themeId:'tea-window',players:['a']},s,1001)
  assert.ok(started.activeId,'整理后能开新局')
  assert.throws(()=>deleteTravelTrip(started.activeId,s),/先结束旅程/)
  finishTravel(started.activeId,s,1002)
  clearFinishedTravelTrips(s)
  assert.equal(readTravelState(s).trips.length,0)
})

test('P1-5 明信片可单删，旅途见闻保留',()=>{
  const s=storage()
  const st=startTravel({themeId:'tea-window',players:['a']},s,100)
  const tripId=st.activeId
  const withTurn=addTravelTurn(tripId,'看到一盏灯',s,101)
  const turnId=withTurn.trips[0].turns[0].id
  saveTravelReply(tripId,turnId,'a','灯下有茶。',s,102)
  collectTravelPostcard(tripId,turnId,s,103)
  const card=readTravelState(s).postcards[0]
  deleteTravelPostcard(card.id,s)
  const after=readTravelState(s)
  assert.equal(after.postcards.length,0)
  assert.equal(after.trips[0].turns[0].replies[0].text,'灯下有茶。')
})

test('P1-6 零食/鱼塘存档上限：超限形状被拒，写入自动整理最旧',()=>{
  const archive=i=>({id:'s'+i,flavor:'mint',label:'薄荷脆糖',players:['a'],startedAt:i*1000,expiresAt:i*1000+1800000,turns:[],endedAt:i*1000+1,endReason:'ended'})
  const tooMany={version:1,labels:{},session:null,archives:Array.from({length:10000},(_,i)=>archive(i))}
  assert.equal(validSnacksState(tooMany),false,'10000 条回忆不再通过')
  const hugeAnswer={version:1,labels:{},session:null,archives:[{...archive(1),turns:[{id:'t',text:'问',at:1000,answers:[{assistantId:'a',text:'字'.repeat(120000),at:1000}],skipped:[]}]}]}
  assert.equal(validSnacksState(hugeAnswer),false,'单条 12 万字不再通过')
  // 写路径：满 60 条时结束新局，淘汰最旧而不是报错/顶配额
  const s=storage({[SNACKS_KEY]:JSON.stringify({version:1,labels:{},session:null,archives:Array.from({length:MAX_SNACK_ARCHIVES},(_,i)=>archive(i))})})
  const session=startSnackSession({flavor:'mint',players:['a']},s,10_000_000).session
  finishSnackSession(session.id,s,10_000_100)
  const after=readSnacksState(s)
  assert.equal(after.archives.length,MAX_SNACK_ARCHIVES)
  assert.equal(after.archives[0].id,session.id)
  assert.ok(!after.archives.some(a=>a.id==='s'+(MAX_SNACK_ARCHIVES-1)),'最旧一条被整理掉')
  deleteSnackArchive(session.id,s)
  assert.equal(readSnacksState(s).archives.length,MAX_SNACK_ARCHIVES-1)
  // 鱼塘 records 上限
  const record=i=>({id:'r'+i,pond:'浪漫',target:'月光',conversationId:'c',players:['a'],startedAt:i,result:'cancelled',finishedAt:i+1})
  assert.equal(validFishState({version:1,round:null,records:Array.from({length:100000},(_,i)=>record(i)),pack:{}}),false)
  const fs=storage({[FISH_KEY]:JSON.stringify({version:1,round:null,records:Array.from({length:MAX_FISH_RECORDS},(_,i)=>record(i)),pack:{}})})
  startFishRound({pond:'浪漫',target:'月光',conversationId:'c',players:['a']},fs,5000)
  cancelFishRound(fs,5001)
  assert.equal(readFishState(fs).records.length,MAX_FISH_RECORDS)
})

test('P1-6 回忆/鱼册/旅行册分页渲染，不全量上 DOM',()=>{
  assert.match(src('SnacksGame.tsx'),/archives\.slice\(0,archiveShown\)/)
  assert.match(src('SnacksGame.tsx'),/加载更多回忆/)
  assert.match(src('GameHouse.tsx'),/catches\.slice\(0,bookShown\)/)
  assert.match(src('TravelGame.tsx'),/archived\.slice\(0,archiveShown\)/)
  assert.match(src('TravelGame.tsx'),/postcards\.slice\(0,cardsShown\)/)
})

test('P1-7 游戏装饰不再内联 SVG：游戏屋复用本地物件图，其他采用 IconImage',()=>{
  for(const file of ['GameHouse.tsx','TravelGame.tsx','SnacksGame.tsx']){
    assert.doesNotMatch(src(file),/<svg/,file)
  }
  for(const file of ['TravelGame.tsx','SnacksGame.tsx'])assert.match(src(file),/from '\.\/icons'/,file)
  const house=src('GameHouse.tsx')
  assert.match(house,/import gameArt from '\.\/assets\/phone-objects\/game-house\.svg'/)
  assert.match(house,/<img className="fish-house-art"[^>]*alt="" aria-hidden="true"\/>/)
})

test('P1-8 鱼塘聊天窗口改 ThemedFields，无原生 select 白框',()=>{
  const house=src('GameHouse.tsx')
  assert.match(house,/SelectField/)
  assert.doesNotMatch(house,/<select/)
  assert.doesNotMatch(src('GameHouse.css'),/option\{[^}]*background:#fff/)
})

test('P1-9 五十问参与者被移除可跳过揭晓，不必删整组',()=>{
  const s=storage()
  const {sessionId}=startQuestionsSession({players:['a','b'],source:'custom',question:'喜欢什么颜色？'},s,100)
  submitQuestionsHuman(sessionId,0,{text:'蓝色'},s,101)
  return askQuestionsAssistant({sessionId,index:0,assistantId:'a',onReply:async()=>'绿色',signal:undefined},s).then(()=>{
    // b 已被移除：替他跳过后可揭晓、推进
    skipQuestionsAssistant(sessionId,0,'b',s,102)
    revealQuestions(sessionId,0,s)
    const round=readQuestionsState(s).sessions[0].rounds[0]
    assert.equal(round.revealed,true)
    assert.equal(round.assistants.find(x=>x.assistantId==='b').skipped,true)
    advanceQuestions(sessionId,0,s)
    assert.equal(readQuestionsState(s).sessions[0].index,1)
    assert.throws(()=>skipQuestionsAssistant(sessionId,0,'a',s),/题目已切换|已经揭晓/)
  })
})

test('P1-10 鱼塘保存失败可恢复：恢复闸期间失败，解除后重试结算',()=>{
  const s=storage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  const event={roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m1',role:'assistant',text:'今晚月光真好'}
  const release=acquireRestoreWriteGate()
  try{
    assert.equal(recordFishMessage(event,s,101),null)
    assert.ok(fishSaveError(),'失败有可见错误')
    assert.equal(fishPendingSettlement()?.messageId,'m1')
  }finally{release()}
  const settled=retryFishSettlement(s,102)
  assert.equal(settled?.result,'caught','解除后重试结算成功，本轮未被毒化')
  assert.equal(fishSaveError(),'')
  assert.equal(fishPendingSettlement(),null)
  assert.equal(readFishState(s).records.length,1)
})

test('P1-10 配额失败后后续真消息仍可结算',()=>{
  const inner=storage()
  let failWrites=false
  const s={...inner,get length(){return inner.length},key:i=>inner.key(i),getItem:k=>inner.getItem(k),
    setItem:(k,v)=>{if(failWrites)throw Error('QuotaExceededError');inner.setItem(k,v)},removeItem:k=>inner.removeItem(k)}
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  failWrites=true
  assert.equal(recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m1',role:'assistant',text:'月光'},s,101),null)
  failWrites=false
  // 不重试旧事件，下一条真消息照常结算
  const settled=recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:'m2',role:'assistant',text:'又是月光'},s,102)
  assert.equal(settled?.result,'caught')
  assert.equal(fishPendingSettlement(),null)
})

test('P2 判定对称：用户代码块/引用贴词不判溜走，普通说出才判',()=>{
  const s=storage()
  const round=startFishRound({pond:'浪漫',target:'月光',conversationId:'c1',players:['a']},s,100).round
  const user=(text,id)=>recordFishMessage({roundId:round.id,conversationId:'c1',assistantId:'a',messageId:id,role:'user',text},s,101)
  assert.equal(user('```\n月光\n```','u1'),null)
  assert.equal(user('> 月光','u2'),null)
  assert.equal(user('`月光`','u3'),null)
  assert.equal(matchFishWord('月','月'),true)
  assert.equal(user('今晚的月光呢','u4')?.result,'escaped')
  assert.match(src('GameHouse.tsx'),/只有一个字的秘密词很容易被自然说出来/)
})

test('P2 结算一致与群聊 Taglet/重新生成接线',()=>{
  const app=src('App.tsx'),circle=src('CompanionCircle.tsx')
  // 私聊：用户结算在成功路径，先用户后助手；重新生成判助手新文
  assert.match(app,/结算口径一致/)
  assert.match(app,/fishRegenRoundId/)
  assert.doesNotMatch(app,/if\(fishRoundId&&userMessage\.id\)recordFishMessage\(\{roundId:fishRoundId,conversationId:sendConversationId,assistantId:target,messageId:userMessage\.id,role:'user'[^}]*\}\)\s*\n\s*if\(options\.insertUser/)
  // 群聊：点选与手打同一判定；重新生成判新文
  assert.match(circle,/点选发言与手打发言同一鱼塘判定/)
  assert.match(circle,/enqueueGroupTurn\(userMessage,delivery,fishRoundId\)/)
  const regen=circle.slice(circle.indexOf('async function rerunGroup'),circle.indexOf('const me='))
  assert.match(regen,/recordFishMessage/)
})

test('P2 私人藏书室文案、PhoneObjectIcon 不盖自定义图标不改几何',()=>{
  assert.doesNotMatch(src('StudyRoom.tsx'),/私人藏书室/)
  const css=src('PhoneObjectIcon.css')
  assert.match(css,/:has\(\.ui-icon-bitmap,\.ui-icon-text\)/)
  assert.doesNotMatch(css,/inline-size:(35|51|54)px/)
  assert.match(css,/visibility:hidden/)
})

test('P2 游戏回复关思考（含 MiMo），400 去参重试',()=>{
  assert.deepEqual(noThinkingParams('deepseek-chat'),{thinking:{type:'disabled'}})
  assert.deepEqual(noThinkingParams('mimo-v2-pro'),{thinking:{type:'disabled'}})
  const app=src('App.tsx')
  const game=app.slice(app.indexOf('async function requestInteractiveReply('),app.indexOf('const replyInGame:GameReply='))
  assert.match(game,/noThinkingParams\(model\.model/)
  assert.match(game,/response\.status===400&&Object\.keys\(thinkingOff\)\.length/)
})

test('P2 零食迟到回复留记录不写正文',async()=>{
  const s=storage()
  const session=startSnackSession({flavor:'mint',players:['a']},s,1000).session
  const turn=appendSnackTurn(session.id,'聊聊',s,1100).session.turns.at(-1)
  let clock=1100
  await assert.rejects(requestSnackReply({sessionId:session.id,turnId:turn.id,assistantId:'a',
    onReply:async()=>{clock=session.expiresAt+1;return '迟到的回复'},signal:undefined,storage:s,clock:()=>clock}),/迟到的回复没有写入/)
  const after=readSnacksState(s)
  assert.equal(after.lateNotices?.length,1)
  assert.equal(after.lateNotices[0].reason,'expired')
  assert.ok(!JSON.stringify(after).includes('迟到的回复'),'不存迟到正文')
  assert.match(src('SnacksGame.tsx'),/迟到未写入的回复/)
})

test('P2 五十问答案落盘清洗（思考段/卡片/隐藏标签）',async()=>{
  const s=storage()
  const {sessionId}=startQuestionsSession({players:['a'],source:'custom',question:'颜色？'},s,100)
  submitQuestionsHuman(sessionId,0,{text:'蓝'},s,101)
  await askQuestionsAssistant({sessionId,index:0,assistantId:'a',
    onReply:async()=>'<think>内部推理</think>绿色。<option>选项</option>',signal:undefined},s)
  const answer=readQuestionsState(s).sessions[0].rounds[0].assistants[0]
  assert.equal(answer.text,'绿色。')
  assert.equal(answer.skipped,false)
})

test('P2 导入错误中文 + 合并/清空四游戏',()=>{
  const s=storage()
  for(const fn of [()=>importFishPack('{bad',s),()=>importTravelThemes('{bad',s),
    ()=>importSnackLabels('{bad',s),()=>importQuestionsPack('{bad',s)])
    assert.throws(fn,/不是有效的 JSON/)
  importFishPack('{"浪漫":["月光"]}',s)
  importFishPack('{"浪漫":["雨滴"],"幻想":["星尘"]}',s,'merge')
  assert.deepEqual(readFishState(s).pack,{浪漫:['月光','雨滴'],幻想:['星尘']})
  clearFishPack(s);assert.deepEqual(readFishState(s).pack,{})
  importTravelThemes('[{"title":"小岛","scene":"沙滩","invitation":"去哪"}]',s)
  importTravelThemes('[{"title":"雪原","scene":"雪","invitation":"看什么"}]',s,'merge')
  assert.equal(readTravelState(s).themes.length,2)
  clearTravelThemes(s);assert.equal(readTravelState(s).themes.length,0)
  importSnackLabels('{"mint":"薄荷糖"}',s)
  importSnackLabels('{"lemon":"柠檬糖"}',s,'merge')
  assert.deepEqual(readSnacksState(s).labels,{mint:'薄荷糖',lemon:'柠檬糖'})
  importQuestionsPack('["题一"]',s)
  importQuestionsPack('["题二","题一"]',s,'merge')
  assert.deepEqual(readQuestionsState(s).pack,['题一','题二'])
  clearQuestionsPack(s);assert.equal(readQuestionsState(s).pack,null)
})

test('P2 分类备份含游戏、恢复旧备份提示',()=>{
  for(const key of [FISH_KEY,TRAVEL_KEY,'ai-home.gameQuestions.v1',SNACKS_KEY])
    assert.equal(categoryOfLocalKey(key),'chat',key)
  const s=storage({[FISH_KEY]:JSON.stringify(readFishState(storage()))})
  assert.ok(collectBackupLocal(s,'chat')[FISH_KEY],'聊天分类收集含游戏')
  const envelope=makeBackupEnvelope('chat',collectBackupLocal(s,'chat'),{})
  assert.ok(localKeysForRestore(envelope,'chat')[FISH_KEY],'聊天分类恢复带回游戏')
  const center=src('BackupCenter.tsx')
  assert.match(center,/这份备份包含游戏存档/)
  assert.match(center,/回到那一天.*当前游戏进度|当前游戏进度.*会被清掉/)
})

test('P2 第三位助手明示 + owner 选中态不陈旧',()=>{
  for(const file of ['GameHouse.tsx','TravelGame.tsx','QuestionsGame.tsx','SnacksGame.tsx'])
    assert.match(src(file),/暂未加入/,file)
  assert.match(src('GameHouse.tsx'),/selectedOwner=members\.some/)
  assert.match(src('TravelGame.tsx'),/selectedOwner=members\.some/)
  assert.match(src('QuestionsGame.tsx'),/selectedOwner=members\.some/)
  assert.match(src('QuestionsGame.tsx'),/selectedSetter=members\.some/)
  // 模块收到全员名单才能明示第三位
  assert.match(src('GameHouse.tsx'),/moduleProps=\{assistants,/)
})
