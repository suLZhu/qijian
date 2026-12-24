import test from 'node:test'
import assert from 'node:assert/strict'
import {
  TRAVEL_KEY,TRAVEL_THEMES,readTravelState,validTravelState,importTravelThemes,
  startTravel,addTravelTurn,travelReplyRequest,saveTravelReply,
  pendingTravelPlayers,skipTravelPending,collectTravelPostcard,finishTravel,
} from '../src/travelGame.mjs'
import {acquireRestoreWriteGate,markRestoreCommittedAwaitingReload,clearRestoreCommittedForTests,RESTORE_JOURNAL_KEY} from '../src/restoreWriteGate.mjs'

const storage=()=>{const m=new Map();return {getItem:key=>m.get(key)??null,setItem:(key,value)=>m.set(key,String(value)),removeItem:key=>m.delete(key),get length(){return m.size},key:i=>[...m.keys()][i]}}
function trip(state){return state.trips.find(t=>t.id===state.activeId)}
function begin(s,players=['a']){return trip(startTravel({themeId:TRAVEL_THEMES[0].id,players},s,1))}
function observe(s,t,text='走进一扇窗，看到一盏小灯'){return trip(addTravelTurn(t.id,text,s,2)).turns.at(-1)}

test('旅途默认空册，双人出发/真实回信/明信片/完结可恢复，不生成假回复',()=>{
  const s=storage()
  assert.deepEqual(readTravelState(s),{version:1,themes:[],activeId:null,trips:[],postcards:[]})
  assert.equal(s.length,0)
  assert.equal(TRAVEL_THEMES.length,5)
  const t=begin(s),turn=observe(s,t)
  assert.equal(readTravelState(s).postcards.length,0)
  assert.throws(()=>collectTravelPostcard(t.id,turn.id,s))
  assert.throws(()=>finishTravel(t.id,s))
  const request=travelReplyRequest(t.id,turn.id,'a',s)
  assert.equal(request.kind,'travel');assert.equal(request.useRecent,false);assert.deepEqual(request.history,[])
  assert.match(request.prompt,/看到一盏小灯/)
  const before=s.getItem(TRAVEL_KEY)
  assert.throws(()=>saveTravelReply(t.id,turn.id,'a','<think>隐藏</think>',s))
  assert.equal(s.getItem(TRAVEL_KEY),before)
  const result=saveTravelReply(t.id,turn.id,'a','我想在窗边放一本书。',s,3)
  assert.equal(trip(result).turns[0].replies[0].text,'我想在窗边放一本书。')
  collectTravelPostcard(t.id,turn.id,s,4)
  collectTravelPostcard(t.id,turn.id,s,5)
  finishTravel(t.id,s,6)
  const saved=readTravelState(s)
  assert.equal(saved.activeId,null);assert.equal(saved.trips[0].finishedAt,6)
  assert.equal(saved.postcards.length,1);assert.equal(saved.postcards[0].turnId,turn.id)
  assert.equal(saved.trips[0].turns[0].replies[0].text,'我想在窗边放一本书。')
  assert.ok(validTravelState(saved))
})

test('三人同一旅程仅对所选同行者请求，部分成功立即保存，重试只缺失助手，历史各自隔离',()=>{
  const s=storage(),t=begin(s,['a','b']),turn=observe(s,t,'捡到一块石头')
  assert.throws(()=>travelReplyRequest(t.id,turn.id,'c',s))
  saveTravelReply(t.id,turn.id,'a','属于甲的私人旅途见闻',s,3)
  const saved=trip(readTravelState(s))
  assert.deepEqual(pendingTravelPlayers(saved,saved.turns.at(-1)),['b'])
  assert.throws(()=>travelReplyRequest(t.id,turn.id,'a',s))
  assert.throws(()=>saveTravelReply(t.id,turn.id,'a','重复的回信',s))
  assert.throws(()=>addTravelTurn(t.id,'提前发送下一轮',s))
  const request=travelReplyRequest(t.id,turn.id,'b',s)
  assert.ok(!JSON.stringify(request).includes('属于甲的私人旅途见闻'))
  saveTravelReply(t.id,turn.id,'b','属于乙的旅行见闻',s,4)
  const turn2=observe(s,t,'继续沿着溪流走')
  const aRequest=travelReplyRequest(t.id,turn2.id,'a',s),bRequest=travelReplyRequest(t.id,turn2.id,'b',s)
  assert.equal(aRequest.history[1].content,'属于甲的私人旅途见闻')
  assert.equal(bRequest.history[1].content,'属于乙的旅行见闻')
  assert.ok(!JSON.stringify(aRequest).includes('属于乙的旅行见闻'))
  assert.ok(!JSON.stringify(bRequest).includes('属于甲的私人旅途见闻'))
  assert.match(aRequest.prompt,/继续沿着溪流走/)
})

test('显式跳过未回信不会伪造回执；旧旅程、旧轮回复无效；可留真正部分回复的明信片',()=>{
  const s=storage(),t=begin(s,['a','b']),turn=observe(s,t)
  saveTravelReply(t.id,turn.id,'a','甲的回复',s)
  assert.throws(()=>collectTravelPostcard(t.id,turn.id,s))
  skipTravelPending(t.id,turn.id,s)
  assert.throws(()=>saveTravelReply(t.id,turn.id,'b','迟来的旧回复',s))
  collectTravelPostcard(t.id,turn.id,s)
  const card=readTravelState(s).postcards[0]
  assert.equal(card.turnId,turn.id)
  const result=trip(readTravelState(s)).turns[0]
  assert.equal(result.replies.length,1);assert.deepEqual(result.skipped,['b'])
  const next=observe(s,t,'新观察')
  skipTravelPending(t.id,next.id,s)
  assert.throws(()=>collectTravelPostcard(t.id,next.id,s))
  finishTravel(t.id,s);const newTrip=begin(s,['b'])
  assert.notEqual(newTrip.id,t.id);assert.throws(()=>saveTravelReply(t.id,turn.id,'a','旧回信跨旅程',s))
})

test('五种可选主题和私人 JSON 主题不混入全局提示词；替换主题包也保留既有旅行快照',()=>{
  const s=storage(),original={title:'私人小岛',scene:'云朵是纸绘的',invitation:'挑一种颜色吧'}
  importTravelThemes([original],s)
  const initial=readTravelState(s)
  assert.equal(initial.themes.length,1)
  const t=trip(startTravel({themeId:initial.themes[0].id,players:['a']},s))
  importTravelThemes({themes:[{title:'新岛',scene:'新场景',invitation:'新问题'}]},s)
  const saved=readTravelState(s)
  assert.equal(saved.themes[0].title,'新岛')
  assert.equal(trip(saved).theme.title,'私人小岛')
  const before=s.getItem(TRAVEL_KEY)
  assert.throws(()=>importTravelThemes([{title:'坏文件',scene:'缺邀请'}],s))
  assert.equal(s.getItem(TRAVEL_KEY),before)
  const turn=observe(s,t)
  const request=travelReplyRequest(t.id,turn.id,'a',s)
  assert.match(request.prompt,/私人小岛/);assert.ok(!request.prompt.includes('新场景'))
})

test('恢复闸、损坏存档及残留 journal 拦住旅行写入与模型请求',()=>{
  const s=storage()
  s.setItem(TRAVEL_KEY,'bad')
  assert.throws(()=>begin(s));assert.equal(s.getItem(TRAVEL_KEY),'bad')
  s.removeItem(TRAVEL_KEY)
  const t=begin(s),turn=observe(s,t)
  let before=s.getItem(TRAVEL_KEY)
  const release=acquireRestoreWriteGate()
  try{assert.throws(()=>travelReplyRequest(t.id,turn.id,'a',s));assert.throws(()=>saveTravelReply(t.id,turn.id,'a','禁止写入',s));assert.equal(s.getItem(TRAVEL_KEY),before)}finally{release()}
  s.setItem(RESTORE_JOURNAL_KEY,JSON.stringify({id:'leftover'}))
  assert.throws(()=>travelReplyRequest(t.id,turn.id,'a',s));assert.throws(()=>skipTravelPending(t.id,turn.id,s))
  assert.equal(s.getItem(TRAVEL_KEY),before);s.removeItem(RESTORE_JOURNAL_KEY)
  markRestoreCommittedAwaitingReload()
  try{assert.throws(()=>travelReplyRequest(t.id,turn.id,'a',s));assert.throws(()=>saveTravelReply(t.id,turn.id,'a','不落盘',s))}finally{clearRestoreCommittedForTests()}
  assert.equal(s.getItem(TRAVEL_KEY),before)
  assert.equal(trip(saveTravelReply(t.id,turn.id,'a','恢复完成以后再回信',s)).turns[0].replies.length,1)
})

test('备份形状检查拒绝篡改参与人、伪造明信片和重复回复',()=>{
  const s=storage(),t=begin(s),turn=observe(s,t)
  const base=readTravelState(s)
  assert.ok(validTravelState(base))
  const corrupt=structuredClone(base)
  corrupt.trips[0].turns[0].replies=[{assistantId:'外人',text:'假回信',at:1}]
  assert.equal(validTravelState(corrupt),false)
  const fake=structuredClone(base)
  fake.postcards=[{id:'fake',tripId:t.id,turnId:turn.id,at:3}]
  assert.equal(validTravelState(fake),false)
  saveTravelReply(t.id,turn.id,'a','真实回信',s)
  const double=readTravelState(s);double.trips[0].turns[0].replies.push({...double.trips[0].turns[0].replies[0]})
  assert.equal(validTravelState(double),false)
})

test('模型请求本身不写入，保存失败保留缺失回信、可重试，绝不假装已收藏',()=>{
  const s=storage(),t=begin(s),turn=observe(s,t)
  const before=s.getItem(TRAVEL_KEY)
  const request=travelReplyRequest(t.id,turn.id,'a',s)
  assert.equal(request.kind,'travel')
  assert.equal(s.getItem(TRAVEL_KEY),before)
  const setter=s.setItem
  s.setItem=()=>{throw Error('QuotaExceededError')}
  assert.throws(()=>saveTravelReply(t.id,turn.id,'a','真实返回但写盘失败',s))
  assert.equal(s.getItem(TRAVEL_KEY),before)
  assert.deepEqual(pendingTravelPlayers(trip(readTravelState(s)),trip(readTravelState(s)).turns[0]),['a'])
  assert.throws(()=>collectTravelPostcard(t.id,turn.id,s))
  s.setItem=setter
  saveTravelReply(t.id,turn.id,'a','重试成功真实回信',s)
  collectTravelPostcard(t.id,turn.id,s)
  assert.equal(readTravelState(s).postcards.length,1)
})
