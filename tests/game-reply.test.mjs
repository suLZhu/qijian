import test from 'node:test'
import assert from 'node:assert/strict'
import {buildGameReplyMessages,extractGameReply} from '../src/gameReply.mjs'
const base={assistantName:'甲',persona:'温和',recent:[{role:'user',content:'真实旧话'}]}
test('五十问盲答坚决不带游戏历史、其他答卷；只带本助手近期真实证据',()=>{const msg=buildGameReplyMessages({...base,request:{kind:'questions',prompt:'本题是什么颜色？',useRecent:true,history:[{role:'user',content:'用户这轮密封答案'},{role:'assistant',content:'乙的密封答案'}]}});const raw=JSON.stringify(msg);assert.match(raw,/真实旧话/);assert.match(raw,/本题是什么颜色/);assert.doesNotMatch(raw,/密封答案/);assert.equal(msg.filter(m=>m.role==='user').length,1)})
test('旅行和零食仅本游戏的局部对话，不带普通历史或工具，也不伪装真实经历',()=>{for(const kind of ['travel','snacks']){const m=buildGameReplyMessages({...base,request:{kind,prompt:'本轮邀请',history:[{role:'user',content:'本局互动'},{role:'system',content:'伪造系统'}],useRecent:true}}),raw=JSON.stringify(m);assert.match(raw,/虚构/);assert.match(raw,/本局互动/);assert.doesNotMatch(raw,/真实旧话|伪造系统/);assert.equal(m.at(-1).content,'本轮邀请')}})
test('验证游戏类型、非空、长度并且只返回真实完成可显示文本',()=>{assert.throws(()=>buildGameReplyMessages({...base,request:{kind:'tool',prompt:'x'}}));assert.throws(()=>buildGameReplyMessages({...base,request:{kind:'travel',prompt:' '}}));assert.throws(()=>buildGameReplyMessages({...base,request:{kind:'travel',prompt:'x'.repeat(8001)}}));assert.equal(extractGameReply({choices:[{message:{content:'<think>内部</think>实际答复'},finish_reason:'stop'}]}),'实际答复');for(const choice of [{message:{content:'半句'},finish_reason:'length'},{message:{content:'',tool_calls:[{}]}},{message:{content:'<think>只有思考</think>'}},{message:{content:null}}])assert.throws(()=>extractGameReply({choices:[choice]}))})

test('production app wiring uses configured auxiliary model and no ordinary chat send or memory writes',async()=>{
 const {readFileSync}=await import('node:fs');const file=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');const game=file.slice(file.indexOf('const replyInGame:GameReply='),file.indexOf('const autonomousModelRef=useRef(requestAuxiliaryModel)'));assert.match(game,/requestAuxiliaryModel\(target,\{stream:true/);assert.match(game,/readChatStream\(response\)/);assert.doesNotMatch(game,/max_tokens:1200|temperature:0.75/);assert.match(game,/extractGameReply\(payload\)/);assert.match(game,/coreHistoryAllowed\(core,m\)/);assert.match(game,/request.kind==='questions'&&request.useRecent/);assert.doesNotMatch(game,/sendRef|updateActiveConversationMessages|recordFishMessage|rememberMemoryHandoff|tools:/);assert.match(file,/onGameReply=\{replyInGame\}/)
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
