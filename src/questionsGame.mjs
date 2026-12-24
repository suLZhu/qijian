import {isRestoreWriteGateActive,isRestoreCommittedAwaitingReload,leftoverRestoreJournal} from './restoreWriteGate.mjs'
import {cleanupMessageText} from './messageCleanup.mjs'
import {stripTagletCards} from './tagletCards.mjs'
import {OVER_LIMIT_ACCEPT_FACTOR,gameWriteBudget,jsonSize,dropCountToFit,trimNotice,evictNotice,utf8ByteLength,createStorageNotice} from './gameQuota.mjs'
// 答案落盘前与其它游戏同一清洗口径：去隐藏标签/思考段/互动卡片，只留可见文字。
const cleanAnswer=v=>cleanupMessageText(stripTagletCards(String(v??''))).replace(/<think\b[^>]*>[\s\S]*?(?:<\/think>|$)/gi,'').replace(/<(option|action)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,'').trim()

// This game owns a local-only ledger. The request bridge sees exactly one
// question, not the ledger, the human's answer or another assistant's answer.
export const QUESTIONS_KEY='ai-home.gameQuestions.v1'
export const QUESTIONS_EVENT='qijian:game-questions-updated'
export const PRACTICE_QUESTIONS=Object.freeze([
  '如果要把此刻画成一张地图，你会标记什么地方？',
  '用一种声音比喻我们聊天的节奏。',
  '有什么不起眼的小事，会让你觉得一天很好？',
  '设计一件我们可以一起完成的小作品，描述你负责的部分。',
  '给今天的对话留一张便签，你会写下什么？',
])
const MAX_QUESTION=500, MAX_ANSWER=12000, MAX_ITEMS=100, MAX_SESSIONS=100
const str=(v,max)=>typeof v==='string'&&!!v.trim()&&v.length<=max
const validQuestion=q=>str(q,MAX_QUESTION)
const validDeck=(deck,maxItems=MAX_ITEMS)=>Array.isArray(deck)&&deck.length>0&&deck.length<=maxItems&&deck.every(validQuestion)
const MAX_QUESTIONS_BYTES=1536*1024
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v)
const validHuman=a=>record(a)&&typeof a.skipped==='boolean'&&(a.skipped?a.text==='':str(a.text,MAX_ANSWER))&&Number.isFinite(a.at)
const validAssistant=a=>record(a)&&str(a.assistantId,200)&&typeof a.skipped==='boolean'&&str(a.text,MAX_ANSWER)&&a.skipped===isSkip(a.text)&&Number.isFinite(a.at)
const validPlayers=p=>Array.isArray(p)&&p.length>=1&&p.length<=2&&p.every(v=>str(v,200))&&new Set(p).size===p.length
const isSkip=text=>/^\s*【跳过】/u.test(text)
const completed=(r,players)=>!!r.human&&players.every(p=>r.assistants.some(a=>a.assistantId===p))
function validRound(r,players){return record(r)&&(r.human===null||validHuman(r.human))&&Array.isArray(r.assistants)&&r.assistants.every(validAssistant)&&r.assistants.every(a=>players.includes(a.assistantId))&&new Set(r.assistants.map(a=>a.assistantId)).size===r.assistants.length&&(r.human!==null||r.assistants.length===0)&&typeof r.revealed==='boolean'&&(!r.revealed||completed(r,players))}
function validSession(s){
  if(!record(s)||!str(s.id,200)||!validPlayers(s.players)||!['practice','personal','custom','assistant'].includes(s.source)||!validDeck(s.questions)||!Number.isFinite(s.startedAt)||!Number.isInteger(s.index)||s.index<0||s.index>s.questions.length||!Array.isArray(s.rounds)||s.rounds.length!==s.questions.length)return false
  if(s.source==='assistant'&&(!s.players.includes(s.questionAuthor)||s.questions.length>50))return false
  return s.rounds.every((r,i)=>validRound(r,s.players)&&(i<s.index?r.revealed:i===s.index||(!r.human&&r.assistants.length===0&&!r.revealed)))
}
// 存量超上限不判损坏（P2-1）：形状成立但组数超限时读侧裁剪保留最近
// （未完成组优先保留），备份校验/恢复/自动备份同一 valid 口径；
// 超过 10 倍仍判损坏。
function normalizeQuestionsState(s){
  if(!record(s)||s.version!==1||!(s.pack===null||validDeck(s.pack,MAX_ITEMS*OVER_LIMIT_ACCEPT_FACTOR))
    ||!Array.isArray(s.sessions)||s.sessions.length>MAX_SESSIONS*OVER_LIMIT_ACCEPT_FACTOR
    ||!s.sessions.every(validSession)||new Set(s.sessions.map(v=>v.id)).size!==s.sessions.length)return null
  const parts=[];let pack=s.pack,sessions=s.sessions
  if(pack&&pack.length>MAX_ITEMS){parts.push('个人题包 '+pack.length+'→'+MAX_ITEMS+' 题');pack=pack.slice(0,MAX_ITEMS)}
  if(sessions.length>MAX_SESSIONS){
    const open=sessions.filter(v=>v.index<v.questions.length)
    const done=sessions.filter(v=>v.index>=v.questions.length)
    const keep=new Set([...open,...done].slice(0,MAX_SESSIONS).map(v=>v.id))
    parts.push('问答册 '+sessions.length+'→'+MAX_SESSIONS+' 组')
    sessions=sessions.filter(v=>keep.has(v.id))
  }
  return {state:parts.length?{...s,pack,sessions}:s,parts}
}
export function validQuestionsState(s){return normalizeQuestionsState(s)!==null}
const notice=createStorageNotice()
export const questionsStorageNotice=()=>notice.get()
const empty=()=>({version:1,pack:null,sessions:[]})
export function readQuestionsState(storage=globalThis.localStorage){
  const raw=storage.getItem(QUESTIONS_KEY)
  if(raw===null){notice.observe(null);return empty()}
  let state;try{state=JSON.parse(raw)}catch{throw new Error('五十问存档损坏，已保留原文，请从备份恢复')}
  const normalized=normalizeQuestionsState(state)
  if(!normalized)throw new Error('五十问存档格式异常，已保留原文，请从备份恢复')
  notice.observe(raw,trimNotice('五十问',normalized.parts))
  return normalized.state
}
function checkWrite(storage){if(isRestoreWriteGateActive()||isRestoreCommittedAwaitingReload()||leftoverRestoreJournal(storage))throw new Error('备份恢复尚未结束，五十问暂不能保存')}
function write(storage,state,shrink=false){
  checkWrite(storage)
  const normalized=normalizeQuestionsState(state)
  if(!normalized)throw Error('五十问数据异常，未写入')
  // 字节超限先淘汰最旧的已结束组（未完成组永不淘汰，保留最近），
  // 预算含四游戏总和（P2-2）；插入序淘汰（尾最旧），不看时间戳。
  let next=normalized.state,raw=JSON.stringify(next),evicted=0
  const budget=gameWriteBudget(storage,QUESTIONS_KEY,MAX_QUESTIONS_BYTES,utf8ByteLength(raw),shrink)
  while(utf8ByteLength(raw)>budget){
    const done=next.sessions.filter(v=>v.index>=v.questions.length)
    if(!done.length)break
    const oldestFirst=done.slice().reverse()
    const drop=Math.max(1,dropCountToFit(utf8ByteLength(raw),budget,oldestFirst.map(jsonSize)))
    evicted+=drop
    const dropIds=new Set(oldestFirst.slice(0,drop).map(v=>v.id))
    next={...next,sessions:next.sessions.filter(v=>!dropIds.has(v.id))}
    raw=JSON.stringify(next)
  }
  if(utf8ByteLength(raw)>budget)throw Error('问答册存档已达上限（四游戏总预算已满），请先删除一组已结束的游戏或整理其他游戏，未覆盖已有记录')
  storage.setItem(QUESTIONS_KEY,raw)
  notice.written(raw,evicted?evictNotice('五十问',['已结束问答最旧 '+evicted+' 组']):'')
  if(typeof window!=='undefined')window.dispatchEvent(new CustomEvent(QUESTIONS_EVENT))
  return next
}
export function importQuestionsPack(raw,storage=globalThis.localStorage,mode='replace'){
  let input=raw
  if(typeof raw==='string'){try{input=JSON.parse(raw)}catch{throw Error('题包不是有效的 JSON，请检查括号和引号后再导入')}}
  const pack=Array.isArray(input)?input:input?.questions
  if(!validDeck(pack))throw Error('题包须为 JSON 题目数组（1–100 题，每题最多 500 字），或含 questions 数组的对象')
  const state=readQuestionsState(storage)
  const incoming=pack.map(q=>q.trim())
  // Existing sessions keep their frozen deck; importing never changes an ongoing question.
  if(mode==='merge'){
    const merged=[...new Set([...(state.pack||[]),...incoming])]
    if(merged.length>MAX_ITEMS)throw Error('合并后题包超过 100 题，请先清空题包或改用替换导入')
    return write(storage,{...state,pack:merged})
  }
  return write(storage,{...state,pack:incoming})
}
export function clearQuestionsPack(storage=globalThis.localStorage){
  const state=readQuestionsState(storage)
  return write(storage,{...state,pack:null},true)
}
function newId(){return globalThis.crypto?.randomUUID?.()||`${Date.now()}-${Math.random().toString(36).slice(2)}`}
function same(a,b){return a.length===b.length&&a.every((v,i)=>v===b[i])}
export function startQuestionsSession({players,source,question,questionAuthor},storage=globalThis.localStorage,now=Date.now()){
  const state=readQuestionsState(storage)
  if(!validPlayers(players)||!['practice','personal','custom','assistant'].includes(source))throw Error('请选择一位或两位不同的助手与题目类型')
  if(source==='assistant'&&!players.includes(questionAuthor))throw Error('出题助手必须是本局参与者')
  const deck=source==='practice'?PRACTICE_QUESTIONS:source==='personal'?state.pack:[question]
  if(!validDeck(deck))throw Error(source==='personal'?'请先导入个人题包':'请填写题目（最多 500 字）')
  const normalized=deck.map(q=>q.trim())
  const existing=state.sessions.find(s=>s.index<s.questions.length&&s.source===source&&(source!=='assistant'||s.questionAuthor===questionAuthor)&&same([...s.players].sort(),[...players].sort())&&same(s.questions,normalized))
  if(existing)return {state,sessionId:existing.id}
  if(state.sessions.length>=MAX_SESSIONS)throw Error('本机已保存 100 组游戏，请先备份并删除一组已结束的游戏')
  const session={id:newId(),players:[...players],source,...(source==='assistant'?{questionAuthor}:{}),questions:normalized,rounds:normalized.map(()=>({human:null,assistants:[],revealed:false})),index:0,startedAt:now}
  return {state:write(storage,{...state,sessions:[session,...state.sessions]}),sessionId:session.id}
}
// Assistant questions are generated only on an explicit user action. Pass previous
// question texts, never anyone's answer or the ordinary chat transcript.
export function questionGenerationRequest(previous=[]){
  const shown=previous.slice(-12).map(q=>String(q).slice(0,MAX_QUESTION))
  return {kind:'questions',purpose:'question',useRecent:false,prompt:'请你自己创作一道适合两人或三人同时独立回答的默契问题，可以关于彼此、日常、爱好或有趣的想象。不要代替参与者作答，不要包含答案或透露别人的隐私，不假设未提供的真实经历。只输出一道自然中文问题，以问号结束，最多 500 字，不要编号或说明。'+(shown.length?'\n已经问过这些题（不要重复）：'+JSON.stringify(shown):'')}
}
function generatedQuestion(raw,previous){
  const q=typeof raw==='string'?cleanAnswer(raw):''
  if(!validQuestion(q)||/[\r\n]/.test(q)||!/[？?]$/.test(q)||/(?:答案[:：]|^【跳过】)/u.test(q))throw Error('助手未返回一道有效问题，请重新出题')
  if(previous.includes(q))throw Error('这道题已经问过，请重新出题')
  return q
}
export async function generateQuestionsSession({players,assistantId,onReply,signal},storage=globalThis.localStorage){
  checkWrite(storage)
  if(!validPlayers(players)||!players.includes(assistantId)||typeof onReply!=='function'||signal?.aborted)throw Error('请选择本局出题助手')
  const existing=readQuestionsState(storage).sessions.find(s=>s.source==='assistant'&&s.questionAuthor===assistantId&&s.index<s.questions.length&&same([...s.players].sort(),[...players].sort()))
  if(existing)return {state:readQuestionsState(storage),sessionId:existing.id}
  const key=JSON.stringify(['generate',assistantId,...[...players].sort()])
  if(pending.has(key))throw Error('正在出题，请稍等')
  pending.add(key)
  try{
    const response=await onReply(assistantId,questionGenerationRequest(),signal)
    if(signal?.aborted)throw Error('已取消出题')
    const question=generatedQuestion(response,[])
    return startQuestionsSession({players,source:'assistant',question,questionAuthor:assistantId},storage)
  }finally{pending.delete(key)}
}
export async function nextGeneratedQuestion({sessionId,index,onReply,signal},storage=globalThis.localStorage){
  checkWrite(storage)
  const [s,r]=active(readQuestionsState(storage),sessionId,index)
  if(s.source!=='assistant'||!r.revealed||index!==s.questions.length-1||s.questions.length>=50||typeof onReply!=='function'||signal?.aborted)throw Error('请先交换本题答案，或收好这组信笺')
  const key=JSON.stringify(['next-question',sessionId,index])
  if(pending.has(key))throw Error('正在出题，请稍等')
  pending.add(key)
  try{
    const response=await onReply(s.questionAuthor,questionGenerationRequest(s.questions),signal)
    if(signal?.aborted)throw Error('已取消出题')
    const q=generatedQuestion(response,s.questions)
    const state=readQuestionsState(storage),[current,round]=active(state,sessionId,index)
    if(current.source!=='assistant'||!round.revealed||current.questionAuthor!==s.questionAuthor||!same(current.questions,s.questions))throw Error('问答册已变化，新题未保存')
    return write(storage,{...state,sessions:state.sessions.map(v=>v.id===sessionId?{...v,questions:[...v.questions,q],rounds:[...v.rounds,{human:null,assistants:[],revealed:false}],index:index+1}:v)})
  }finally{pending.delete(key)}
}
function active(state,id,index){
  const s=state.sessions.find(s=>s.id===id)
  if(!s||!Number.isInteger(index)||s.index!==index||index>=s.questions.length||index<0)throw Error('题目已切换或本轮已结束，请回到当前游戏')
  return [s,s.rounds[index]]
}
function updateRound(storage,id,index,fn,shrink=false){
  const state=readQuestionsState(storage),[s,round]=active(state,id,index)
  const next=fn(round,s)
  if(next===round)return state
  return write(storage,{...state,sessions:state.sessions.map(v=>v.id===id?{...v,rounds:v.rounds.map((r,i)=>i===index?next:r)}:v)},shrink)
}
export function submitQuestionsHuman(id,index,{text='',skipped=false},storage=globalThis.localStorage,now=Date.now()){
  const answer={text:skipped?'':text.trim(),skipped:!!skipped,at:now}
  if(!validHuman(answer))throw Error('请填写自己的答案（最多 12000 字），或者选择跳过')
  return updateRound(storage,id,index,r=>{
    if(r.human)throw Error('你的答案已封存，本题不能修改')
    return {...r,human:answer}
  })
}
// Request builder deliberately takes a question string, nothing else. The bridge's
// recent context is read per assistant; the game ledger is not normal chat data.
export function questionsRequest(question){
  if(!validQuestion(question))throw Error('题目无效')
  return {kind:'questions',useRecent:true,prompt:'这是用户主动开启的默契游戏，请只回答所选题目，独立作答。涉及往事的内容仅以本次可见的真实聊天上下文为依据，不确定或没有依据时请用【跳过】开头，不虚构经历。你可以按自己的想法回答，不必猜测、索取或模仿别人的答案，也不需要调用工具。回答为自然中文，直接给出答案。\n\n所选题目：\n'+question}
}
// Only the real response returned by onReply can become an assistant's answer.
// Lock concurrent calls by the exact session/round/assistant, permit retry for a
// failed assistant, and re-read the ledger after awaiting the network.
const pending=new Set()
export async function askQuestionsAssistant({sessionId,index,assistantId,onReply,signal},storage=globalThis.localStorage){
  checkWrite(storage)
  let [s,r]=active(readQuestionsState(storage),sessionId,index)
  if(!r.human||r.revealed||!s.players.includes(assistantId))throw Error('请先封存自己的答案，并选择本局参与者')
  if(r.assistants.some(a=>a.assistantId===assistantId))return readQuestionsState(storage)
  if(typeof onReply!=='function')throw Error('助手回合入口尚未连接，未生成答案')
  const key=JSON.stringify([sessionId,index,assistantId])
  if(pending.has(key))throw Error('这位助手正在独立作答，请稍等')
  if(signal?.aborted)throw Error('已取消作答')
  pending.add(key)
  const question=s.questions[index]
  try{
    const response=await onReply(assistantId,questionsRequest(question),signal)
    if(signal?.aborted)throw Error('已取消作答，未保存迟到答案')
    const text=typeof response==='string'?cleanAnswer(response):''
    if(!str(text,MAX_ANSWER))throw Error('助手未返回有效答案（或答案过长），请重试')
    return updateRound(storage,sessionId,index,(round,current)=>{
      if(!round.human||round.revealed||!current.players.includes(assistantId)||current.questions[index]!==question)throw Error('题目已变化，本次答案未保存')
      if(round.assistants.some(a=>a.assistantId===assistantId))return round
      return {...round,assistants:[...round.assistants,{assistantId,text,skipped:isSkip(text),at:Date.now()}]}
    })
  }finally{pending.delete(key)}
}
// 参与者已被移除时替他跳过本题，整组不必删掉才能揭晓。
export function skipQuestionsAssistant(id,index,assistantId,storage=globalThis.localStorage,now=Date.now()){
  return updateRound(storage,id,index,(r,s)=>{
    if(!r.human)throw Error('请先封存自己的答案')
    if(r.revealed)throw Error('本题已经揭晓')
    if(!s.players.includes(assistantId))throw Error('这位助手不是本局参与者')
    if(r.assistants.some(a=>a.assistantId===assistantId))return r
    return {...r,assistants:[...r.assistants,{assistantId,text:'【跳过】这位伙伴已不在栖间，由你替他跳过本题',skipped:true,at:now}]}
  },true)
}
export function revealQuestions(id,index,storage=globalThis.localStorage){return updateRound(storage,id,index,(r,s)=>{if(!completed(r,s.players))throw Error('所有参与者都提交或跳过后才能交换答案');return r.revealed?r:{...r,revealed:true}},true)}
export function advanceQuestions(id,index,storage=globalThis.localStorage){
  const state=readQuestionsState(storage),[s,r]=active(state,id,index)
  if(!r.revealed)throw Error('请先交换本题的答案')
  return write(storage,{...state,sessions:state.sessions.map(v=>v.id===s.id?{...v,index:v.index+1}:v)},true)
}
export function deleteQuestionsSession(id,storage=globalThis.localStorage){
  const state=readQuestionsState(storage)
  if(!state.sessions.some(s=>s.id===id))return state
  return write(storage,{...state,sessions:state.sessions.filter(s=>s.id!==id)},true)
}
// UI uses this when rendering the public reveal area. Pending answers are not
// even returned to the caller; only their status is available before reveal.
export function visibleQuestionAnswers(session,index){
  const round=session?.rounds?.[index]
  if(!round?.revealed||!completed(round,session.players))return null
  return {human:round.human,assistants:session.players.map(id=>round.assistants.find(a=>a.assistantId===id))}
}
