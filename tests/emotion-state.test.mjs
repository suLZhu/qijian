import test from 'node:test'
import assert from 'node:assert/strict'
import 'fake-indexeddb/auto'
import { EMOTION_FACES, EMOTION_TAGS, cleanInnerPhrase, normalizeEmotionState } from '../src/emotionState.mjs'
import { saveTurnEmotion, readLatestEmotion, readRecentTurnEmotions } from '../src/emotionStore.mjs'
import { localHandle } from '../src/localBackend.mjs'

const storage = new Map()
globalThis.localStorage = {
  getItem:key=>storage.get(key) ?? null,
  setItem:(key,value)=>storage.set(key,value),
}
const state = {primaryEmotion:'戏谑',secondaryEmotion:'妒意',emotionIntensity:4,confidence:0.82,innerPhrase:'刚才那个是谁'}
const call = async(path,data)=>{
  const response = await localHandle(path,data ? {method:'POST',body:JSON.stringify(data)} : undefined)
  return {status:response.status,...await response.json()}
}

test('仅接受十七枚举，噪声短语和扩展区汉字',()=>{
  assert.equal(new Set(EMOTION_TAGS).size,17)
  assert.deepEqual(Object.keys(EMOTION_FACES).sort(),[...EMOTION_TAGS].sort())
  assert.equal(new Set(Object.values(EMOTION_FACES)).size,17)
  assert.equal(EMOTION_FACES.雀跃,'😁');assert.equal(EMOTION_FACES.委屈,'😔');assert.equal(EMOTION_FACES.偏爱,'😘')
  assert.equal(EMOTION_FACES.害羞,'😳');assert.equal(EMOTION_FACES.无奈,'🫠');assert.equal(EMOTION_FACES.疑惑,'🤨');assert.equal(EMOTION_FACES.坏笑,'😈');assert.equal(EMOTION_FACES.困倦,'😴')
  assert.notEqual(EMOTION_FACES.悸动,EMOTION_FACES.害羞)
  assert.deepEqual(normalizeEmotionState(state),state)
  assert.equal(cleanInnerPhrase('𠀀！ 别\n离··这🙂么远F'), '𠀀别离这么远')
  assert.equal(cleanInnerPhrase('🔥x，妒！'), '')
  assert.equal(cleanInnerPhrase('打包热水还挺暖手'), '打包热水还挺暖手')
  assert.equal(cleanInnerPhrase('打包热水还挺'), '')
  assert.equal(cleanInnerPhrase('这是一句太长的测试文案不应该被硬砍成前面几字'), '')
  assert.equal(normalizeEmotionState({primaryEmotion:'未知'}),null)
  assert.deepEqual(normalizeEmotionState({...state,secondaryEmotion:'戏谑',emotionIntensity:9,confidence:-1,innerPhrase:'!*x'}),{
    primaryEmotion:'戏谑',emotionIntensity:3,innerPhrase:'',
  })
  assert.equal(normalizeEmotionState('无有效响应'),null)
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

test('旧库原地升级：items 原样保留供 core 迁移，情绪索引可用', async()=>{
  const {IDBFactory} = await import('fake-indexeddb')
  const {MEMORY_DATABASE,openMemoryDatabase} = await import('../src/memoryDatabase.mjs')
  const {MEMORY_SCOPE} = await import('../src/memorySchema.mjs')
  const factory = new IDBFactory()
  const record = {workspaceId:'local',userId:'local',assistantId:'upgraded',personaVersion:'1',person:'upgraded',id:'previous-memory',title:'以前',content:'旧记忆',lifecycle:'active'}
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
    const rows = await new Promise((resolve,reject)=>{
      const req = db.transaction('items').objectStore('items').getAll()
      req.onsuccess=()=>resolve(req.result); req.onerror=()=>reject(req.error)
    })
    assert.deepEqual(rows,[record])
    // 回合情绪只写现行 emotionStates，不得扫描或改写等待迁移的旧 items。
    const transaction=db.transaction.bind(db)
    db.transaction=(names,...args)=>{
      assert.ok(!(typeof names==='string'?[names]:names).includes('items'),'回合情绪触碰旧记忆表')
      return transaction(names,...args)
    }
    await saveTurnEmotion({assistantId:'upgraded',sessionId:'s',assistantMessageId:'m',turnOrder:1,state},db)
    assert.deepEqual(await readLatestEmotion('upgraded',db,undefined,1000),state)
    const after=await new Promise((resolve,reject)=>{
      const req=transaction('items').objectStore('items').getAll()
      req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error)
    })
    assert.deepEqual(after,[record])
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

test('统一回合情绪：已投递群聊、自主、纯语音使用同一助手状态；未投递不写', async()=>{
  const {recordReplyEmotion,emotionReplyText,isCurrentEmotionReply}=await import('../src/emotionStore.mjs')
  const assistantId='delivery-mood'
  const voice={type:'audio/webm',voiceTranscript:'我很开心！'}
  const text=emotionReplyText('',[voice])
  assert.equal(text,'我很开心！')
  assert.equal(isCurrentEmotionReply([{id:'voice',messages:[{role:'assistant',id:'m',content:'',attachments:[voice]}]}],'voice','m',text),true)
  assert.equal(await recordReplyEmotion({assistantId,sessionId:'voice',assistantMessageId:'m',text}),true)
  assert.equal((await readLatestEmotion(assistantId)).primaryEmotion,'雀跃')
  assert.equal(await recordReplyEmotion({assistantId,sessionId:'circle:g',assistantMessageId:'m2',text:'我很想你。'}),true)
  assert.equal((await readLatestEmotion(assistantId)).primaryEmotion,'思念')
  assert.equal(await recordReplyEmotion({assistantId,sessionId:'task',assistantMessageId:'m3',text:'我有点委屈。',isCurrent:()=>false}),false)
  assert.equal((await readLatestEmotion(assistantId)).primaryEmotion,'思念')
  assert.equal(await recordReplyEmotion({assistantId,sessionId:'task',assistantMessageId:'m3',text:'我有点委屈。'}),true)
  assert.equal((await readLatestEmotion(assistantId)).primaryEmotion,'委屈')
  assert.equal(await readLatestEmotion('unrelated-mood'),null)
})
