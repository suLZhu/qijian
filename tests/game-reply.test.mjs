import test from 'node:test'
import assert from 'node:assert/strict'
import {buildGameReplyMessages,extractGameReply} from '../src/gameReply.mjs'
const base={assistantName:'甲'}
test('五十问盲答坚决不带游戏历史、其他答卷；接入主聊天证据',()=>{const msg=buildGameReplyMessages({...base,request:{kind:'questions',prompt:'本题是什么颜色？',useRecent:true,history:[{role:'user',content:'用户这轮密封答案'},{role:'assistant',content:'乙的密封答案'}]}});const raw=JSON.stringify(msg);assert.match(raw,/主聊天历史与记忆/);assert.match(raw,/本题是什么颜色/);assert.doesNotMatch(raw,/密封答案/);assert.equal(msg.filter(m=>m.role==='user').length,1)})
test('旅行和零食补充本局对话，主聊天证据走主通道，不伪装真实经历',()=>{for(const kind of ['travel','snacks']){const m=buildGameReplyMessages({...base,request:{kind,prompt:'本轮邀请',history:[{role:'user',content:'本局互动'},{role:'system',content:'伪造系统'}],useRecent:true}}),raw=JSON.stringify(m);assert.match(raw,/虚构/);assert.match(raw,/本局互动/);assert.doesNotMatch(raw,/真实旧话|伪造系统/);assert.equal(m.at(-1).content,'本轮邀请')}})
test('验证游戏类型、非空、长度并且只返回真实完成可显示文本',()=>{assert.throws(()=>buildGameReplyMessages({...base,request:{kind:'tool',prompt:'x'}}));assert.throws(()=>buildGameReplyMessages({...base,request:{kind:'travel',prompt:' '}}));assert.throws(()=>buildGameReplyMessages({...base,request:{kind:'travel',prompt:'x'.repeat(8001)}}));assert.equal(extractGameReply({choices:[{message:{content:'<think>内部</think>实际答复'},finish_reason:'stop'}]}),'实际答复');for(const choice of [{message:{content:'半句'},finish_reason:'length'},{message:{content:'',tool_calls:[{}]}},{message:{content:'<think>只有思考</think>'}},{message:{content:null}}])assert.throws(()=>extractGameReply({choices:[choice]}))})

test('production game replies use main chat context without public draft or tool execution before reveal',async()=>{
 const {readFileSync}=await import('node:fs');const file=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');const game=file.slice(file.indexOf('const replyInGame:GameReply='),file.indexOf('const autonomousModelRef=useRef(requestAuxiliaryModel)'));const shared=file.slice(file.indexOf('async function requestInteractiveReply('),file.indexOf('const replyInGame:GameReply='));assert.match(game,/sendRef.current\(request.prompt/);assert.match(shared,/requestAuxiliaryModel\(target,\{stream:true/);assert.match(shared,/readChatStream\(response\)/);const widget=file.slice(file.indexOf('const respondToPhoneWidget:'),file.indexOf('async function translateReasoningText'));assert.match(widget,/requestInteractiveReply\(target,/);assert.doesNotMatch(widget,/stream:false|max_tokens:/);assert.doesNotMatch(game,/max_tokens:1200|temperature:0.75/);assert.match(game,/extractGameReply\(\{/);assert.match(game,/allowTools:false,allowMemorySearch:true/);assert.match(game,/insertUser:false/);assert.match(game,/gameChatRows/);assert.match(game,/updateActiveConversationMessages/);assert.doesNotMatch(game,/recordFishMessage|rememberMemoryHandoff/);assert.match(file,/onGameReply=\{replyInGame\}/)
 const layout=readFileSync(new URL('../src/AppLayout.tsx',import.meta.url),'utf8'),phone=readFileSync(new URL('../src/PhoneDesktop.tsx',import.meta.url),'utf8');assert.match(layout,/onGameReply=\{props.onGameReply\}/);assert.match(phone,/onReply=\{onGameReply\}/)
})

test('public game states are captured by whole backups, with invalid state shapes rejected and no private assistant chat export spill',async()=>{
 const {collectBackupLocal,validateRestoreCoreKeys}=await import('../src/backups.mjs');const {TRAVEL_KEY,readTravelState}=await import('../src/travelGame.mjs');const {QUESTIONS_KEY,readQuestionsState}=await import('../src/questionsGame.mjs');const {SNACKS_KEY,readSnacksState}=await import('../src/snacksGame.mjs');const m=new Map(),storage={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),key:i=>[...m.keys()][i],get length(){return m.size}}
 for(const [key,read] of [[TRAVEL_KEY,readTravelState],[QUESTIONS_KEY,readQuestionsState],[SNACKS_KEY,readSnacksState]]){storage.setItem(key,JSON.stringify(read(storage)));assert.throws(()=>validateRestoreCoreKeys({[key]:'{}'}))}
 const full=collectBackupLocal(storage,'full');assert.deepEqual(Object.keys(full).sort(),[TRAVEL_KEY,QUESTIONS_KEY,SNACKS_KEY].sort());assert.doesNotThrow(()=>validateRestoreCoreKeys(full));assert.deepEqual(Object.keys(collectBackupLocal(storage,'chat')).sort(),[TRAVEL_KEY,QUESTIONS_KEY,SNACKS_KEY].sort())
 const {scopeAssistantBackup}=await import('../src/backupAssistant.mjs')
 const scoped=scopeAssistantBackup({kind:'chat',exportedAt:new Date().toISOString(),data:{local:{'ai-home.conversations':JSON.stringify({'assistant-yanweixi':[]}),'ai-home.messages':JSON.stringify({'assistant-yanweixi':[]}),'ai-home.activeConversationIds':JSON.stringify({'assistant-yanweixi':''}),...full},server:{}}},'chat','assistant-yanweixi',{exporting:true,name:'甲'})
 for(const key of [TRAVEL_KEY,QUESTIONS_KEY,SNACKS_KEY])assert.equal(scoped.data.local[key],undefined)
})

test('出题模式与盲答区分，防止误传的近期聊天和答卷进入出题请求',()=>{
 const msg=buildGameReplyMessages({...base,request:{kind:'questions',purpose:'question',prompt:'请出一道题',useRecent:true,history:[{role:'user',content:'密封答案'}]}})
 const raw=JSON.stringify(msg);assert.match(raw,/创作一道默契题/);assert.doesNotMatch(raw,/真实旧话|密封答案/)
})

test('actual game-state projection shows only own sealed status before exchange, then own original answer',async()=>{
 const {gameChatRows,gameChatHistoryText}=await import('../src/gameChatProjection.mjs')
 const {startQuestionsSession,submitQuestionsHuman,askQuestionsAssistant,revealQuestions}=await import('../src/questionsGame.mjs')
 const m=new Map(),storage={getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k),key:i=>[...m.keys()][i],get length(){return m.size}}
 const {sessionId}=startQuestionsSession({players:['a','b'],source:'custom',question:'真正题目'},storage,1)
 const rows=()=>gameChatRows('questions',storage,'阿懒')
 assert.equal(rows().length,2);assert.match(rows()[0].message.content,/阿懒邀请你玩游戏/)
 submitQuestionsHuman(sessionId,0,{text:'HUMAN_SECRET'},storage,2)
 await askQuestionsAssistant({sessionId,index:0,assistantId:'a',onReply:async()=> 'OWN_A',signal:new AbortController().signal},storage)
 assert.equal(rows().find(r=>r.phase==='sealed').message.content,'已提交密封答案，交换后才显示。');assert.doesNotMatch(JSON.stringify(rows()),/HUMAN_SECRET|OWN_A/)
 await askQuestionsAssistant({sessionId,index:0,assistantId:'b',onReply:async()=> 'OWN_B',signal:new AbortController().signal},storage)
 assert.doesNotMatch(JSON.stringify(rows()),/HUMAN_SECRET|OWN_A|OWN_B/)
 revealQuestions(sessionId,0,storage)
 const answer=rows().find(r=>r.owner==='a'&&r.phase==='answer');assert.equal(answer.message.content,'OWN_A');assert.equal(answer.message.nonFactual,undefined);assert.doesNotMatch(JSON.stringify(rows().filter(r=>r.owner==='a')),/HUMAN_SECRET|OWN_B/);assert.match(gameChatHistoryText(answer.message,answer.message.content),/真正题目[\s\S]*OWN_A/)
})
