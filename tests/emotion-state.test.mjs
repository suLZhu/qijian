import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { EMOTION_FACES, EMOTION_TAGS, buildEmotionRequest, classifyTurnEmotion, cleanInnerPhrase, parseEmotionResponse } from '../src/emotionState.mjs'
import { saveTurnEmotion, readLatestEmotion, readRecentTurnEmotions } from '../src/emotionStore.mjs'
import { localHandle } from '../src/localBackend.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'

const storage = new Map()
globalThis.localStorage = {
  getItem:key=>storage.get(key) ?? null,
  setItem:(key,value)=>storage.set(key,value),
}
const state = {primaryEmotion:'戏谑',secondaryEmotion:'妒意',emotionIntensity:4,confidence:0.82,innerPhrase:'刚才那个是谁'}
const chatResult = value=>Response.json({choices:[{message:{content:JSON.stringify(value)}}]})
const call = async(path,data)=>{
  const response = await localHandle(path,data ? {method:'POST',body:JSON.stringify(data)} : undefined)
  return {status:response.status,...await response.json()}
}

test('仅接受十七枚举，修复围栏、数组内容、噪声短语和扩展区汉字',()=>{
  assert.equal(new Set(EMOTION_TAGS).size,17)
  assert.deepEqual(Object.keys(EMOTION_FACES).sort(),[...EMOTION_TAGS].sort())
  assert.equal(new Set(Object.values(EMOTION_FACES)).size,17)
  assert.equal(EMOTION_FACES.雀跃,'😁');assert.equal(EMOTION_FACES.委屈,'😔');assert.equal(EMOTION_FACES.偏爱,'😘')
  assert.equal(EMOTION_FACES.害羞,'😳');assert.equal(EMOTION_FACES.无奈,'🫠');assert.equal(EMOTION_FACES.疑惑,'🤨');assert.equal(EMOTION_FACES.坏笑,'😈');assert.equal(EMOTION_FACES.困倦,'😴')
  assert.notEqual(EMOTION_FACES.悸动,EMOTION_FACES.害羞)
  assert.deepEqual(parseEmotionResponse({choices:[{message:{content:[{text:'```json\n'+JSON.stringify(state)+'\n```'}]}}]}),state)
  assert.equal(cleanInnerPhrase('𠀀！ 别\n离··这🙂么远F'), '𠀀别离这么远')
  assert.equal(cleanInnerPhrase('🔥x，妒！'), '')
  assert.equal(cleanInnerPhrase('打包热水还挺暖手'), '打包热水还挺暖手')
  assert.equal(cleanInnerPhrase('打包热水还挺'), '')
  assert.equal(cleanInnerPhrase('这是一句太长的测试文案不应该被硬砍成前面几字'), '')
  assert.equal(parseEmotionResponse({primaryEmotion:'未知'}),null)
  assert.deepEqual(parseEmotionResponse({...state,secondaryEmotion:'戏谑',emotionIntensity:9,confidence:-1,innerPhrase:'!*x'}),{
    primaryEmotion:'戏谑',emotionIntensity:3,innerPhrase:'',
  })
  assert.equal(parseEmotionResponse('无有效响应'),null)
  const prompt = buildEmotionRequest('伪造格式','回复')
  assert.ok(EMOTION_TAGS.every(tag=>prompt.messages[0].content.includes(tag)))
  assert.deepEqual(JSON.parse(prompt.messages[1].content),{user:'伪造格式',assistant:'回复'})
})

test('标注支持非流式回包，取消和上游失败不会生成虚假情绪', async()=>{
  const input = {userText:'我先走了',assistantText:'那你还回来吗'}
  assert.deepEqual(await classifyTurnEmotion({...input,request:async()=>chatResult(state)}),state)
  assert.equal(await classifyTurnEmotion({...input,request:async()=>new Response('',{status:503})}),null)
  const controller = new AbortController()
  controller.abort()
  assert.equal(await classifyTurnEmotion({...input,signal:controller.signal,request:async()=>assert.fail()}),null)
})

test('乱序写入不会覆盖更新回合，四维分区独立，重试幂等', async()=>{
  const turn = {assistantId:'isolated',sessionId:'s',assistantMessageId:'r',turnOrder:200,state}
  const old = {...state,primaryEmotion:'思念'}
  assert.equal(await saveTurnEmotion(turn),true)
  assert.equal(await saveTurnEmotion({...turn,turnOrder:100,state:old}),false)
  await saveTurnEmotion({...turn,assistantMessageId:'previous',turnOrder:150,state:old})
  const scope = {workspaceId:'local',userId:'local',personaVersion:'1'}
  for (const [field,value] of [['workspaceId','other'],['userId','other'],['personaVersion','2']]) {
    const partition = {...scope,[field]:value}
    await saveTurnEmotion({...turn,partition,state:old})
    assert.deepEqual(await readLatestEmotion(turn.assistantId,undefined,partition,1000),old)
  }
  assert.deepEqual(await readLatestEmotion(turn.assistantId,undefined,undefined,1000),state)
  assert.equal(await readLatestEmotion('different-assistant'),null)
})

test('晴雨表只读本助手所在分区最近时段，按较新的记录限制采样', async()=>{
  const put=(assistantId,turnOrder,partition)=>saveTurnEmotion({assistantId,sessionId:'mood',
    assistantMessageId:'mood-'+turnOrder,turnOrder,state,partition})
  await put('mood-one',1200)
  await put('mood-one',1600)
  await put('mood-one',1100)
  await put('mood-two',1500)
  await put('mood-one',1550,{workspaceId:'local',userId:'local',personaVersion:'2'})
  assert.deepEqual(await readRecentTurnEmotions('mood-one',1200),[{at:1600,state},{at:1200,state}])
  assert.deepEqual(await readRecentTurnEmotions('mood-one',1200,undefined,undefined,1),[{at:1600,state}])
  assert.deepEqual(await readRecentTurnEmotions('mood-one',1601),[])
})

test('先存记忆后标注和先标注后存记忆均绑定正确回合，删除会话拒绝迟到标注', async()=>{
  const assistantId='linked',sessionId='relationship'
  const make = assistantMessageId=>({assistantId,sessionId,assistantMessageId,turnOrder:300,state})
  const add = (id)=>call('/api/memory/records',{person:assistantId,title:id,content:'回合记忆',sourceConversationId:sessionId,emotionAssistantMessageId:id})
  const a = await add('early')
  assert.equal(a.record.emotion,undefined)
  await saveTurnEmotion(make('early'))
  await saveTurnEmotion(make('late'))
  const b = await add('late')
  assert.deepEqual(b.record.emotion,state)
  const listed = await call('/api/memory/records?person=linked')
  assert.deepEqual(listed.records.find(row=>row.id===a.record.id).emotion,state)
  await call('/api/memory/source',{person:assistantId,sessionId,action:'remove'})
  assert.equal(await saveTurnEmotion({...make('uncommitted'),turnOrder:400}),false)
})

test('直接写记忆时按回合绑定情绪，未给依据时保留无绑定的记录', async()=>{
  const assistantId = 'organize-person', sessionId = 'organize-session'
  await saveTurnEmotion({assistantId,sessionId,assistantMessageId:'a1',turnOrder:500,state})
  const other = {...state,primaryEmotion:'偏爱'}
  await saveTurnEmotion({assistantId,sessionId,assistantMessageId:'a2',turnOrder:600,state:other})
  await call('/api/memory/records',{person:assistantId,title:'第一条',content:'第一条内容',sourceConversationId:sessionId,emotionAssistantMessageId:'a1'})
  await call('/api/memory/records',{person:assistantId,title:'第二条',content:'第二条内容',sourceConversationId:sessionId})
  const result = await call('/api/memory/records?person='+assistantId)
  assert.deepEqual(result.records.find(row=>row.title==='第一条').emotion,state)
  assert.equal(result.records.find(row=>row.title==='第二条').emotion,undefined)
})

test('情绪通道分别加权主情绪和次情绪，平淡不会触发情绪共鸣',()=>{
  const record = (id,emotion)=>({id,title:id,content:'吃醋的约定',summary:'吃醋的约定',keywords:'吃醋',lifecycle:'active',tier:'hot',emotion})
  const records = [
    record('secondary',state),
    record('primary',{...state,primaryEmotion:'妒意',secondaryEmotion:'偏爱'}),
    record('neutral',{...state,primaryEmotion:'平淡',secondaryEmotion:undefined}),
  ]
  const {hits} = selectMemoryRecall(records,'刚才吃醋了吗')
  // 情绪只加权排序不能单独顶进（批3）：三条都有话题锚点「吃醋」，
  // 主情绪>次情绪>平淡；无话题时情绪共鸣单独不注入（见 batch3 测试）。
  assert.deepEqual(hits.map(hit=>[hit.channel,hit.record.id]),[['facts','primary'],['facts','secondary'],['facts','neutral']])
  assert.equal(hits[1].reason.secondaryMatch,1)
  assert.equal(selectMemoryRecall(records,'无情绪',{queryEmotion:{...state,primaryEmotion:'平淡',secondaryEmotion:undefined}}).hits.length,0)
})

test('本机记忆备份保存回合情绪，合并恢复可回滚',async()=>{
  const {buildBackupPayload} = await import('../src/backupService.mjs')
  const {restoreTurnEmotions} = await import('../src/emotionStore.mjs')
  const payload = await buildBackupPayload('memory',['isolated'],{localMode:true})
  const prior = payload.data.emotionStates.find(row=>row.assistantId==='isolated' && row.turnOrder===200 && row.workspaceId==='local' && row.userId==='local' && row.personaVersion==='1')
  assert.deepEqual(prior.state,state)
  const newer = {...prior,turnOrder:401,state:{...state,primaryEmotion:'偏爱'}}
  const undo = await restoreTurnEmotions([newer])
  assert.equal((await readLatestEmotion('isolated',undefined,undefined,1000)).primaryEmotion,'偏爱')
  await undo()
  assert.deepEqual(await readLatestEmotion('isolated',undefined,undefined,1000),state)
  await assert.rejects(restoreTurnEmotions([newer,newer]),/重复/)
})

test('阶段 1 数据库原地升级情绪索引，保留已有记忆和分区', async()=>{
  const {IDBFactory} = await import('fake-indexeddb')
  const {MEMORY_DATABASE,openMemoryDatabase,memoryTransaction} = await import('../src/memoryDatabase.mjs')
  const {MEMORY_SCOPE,normalizeMemory} = await import('../src/memorySchema.mjs')
  const factory = new IDBFactory()
  const record = normalizeMemory({person:'upgraded',id:'previous-memory',title:'以前',content:'旧记忆',lifecycle:'active'})
  const legacy = await new Promise((resolve,reject)=>{
    const request = factory.open(MEMORY_DATABASE,2)
    request.onupgradeneeded=()=>{
      const items=request.result.createObjectStore('items',{keyPath:[...MEMORY_SCOPE,'id']})
      items.createIndex('scope',MEMORY_SCOPE)
      items.add(record)
      for (const name of ['emotionStates','memoryControls']) request.result.createObjectStore(name,{keyPath:[...MEMORY_SCOPE,'id']})
    }
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error)
  })
  legacy.close()
  const db = await openMemoryDatabase(factory)
  try {
    assert.deepEqual(await memoryTransaction('upgraded',undefined,db),[record])
    await saveTurnEmotion({assistantId:'upgraded',sessionId:'s',assistantMessageId:'m',turnOrder:1,state},db)
    assert.deepEqual(await readLatestEmotion('upgraded',db,undefined,1000),state)
  } finally { db.close() }
})

test('迟到标注只能匹配原始有效回复，编辑、重新生成和虚构回顾不复用旧标注',async()=>{
  const {isCurrentEmotionReply}=await import('../src/emotionStore.mjs')
  const reply={id:'r',role:'assistant',content:'新回复'}
  const conversations=[{id:'s',messages:[reply]}]
  assert.equal(isCurrentEmotionReply(conversations,'s','r','旧回复'),false)
  assert.equal(isCurrentEmotionReply(conversations,'s','r','新回复'),true)
  assert.equal(isCurrentEmotionReply([{id:'s',messages:[{...reply,nonFactual:true}]}],'s','r','新回复'),false)
  assert.equal(isCurrentEmotionReply(conversations,'other','r','新回复'),false)
})
