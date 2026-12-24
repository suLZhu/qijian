import test from 'node:test'
import assert from 'node:assert/strict'
import {QUESTIONS_KEY,PRACTICE_QUESTIONS,readQuestionsState,validQuestionsState,importQuestionsPack,startQuestionsSession,submitQuestionsHuman,questionsRequest,askQuestionsAssistant,revealQuestions,advanceQuestions,visibleQuestionAnswers,deleteQuestionsSession,generateQuestionsSession,nextGeneratedQuestion} from '../src/questionsGame.mjs'
import {acquireRestoreWriteGate,markRestoreCommittedAwaitingReload,clearRestoreCommittedForTests,RESTORE_JOURNAL_KEY} from '../src/restoreWriteGate.mjs'
const storage=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k),get length(){return m.size},key:i=>[...m.keys()][i]}}
const active=(s,id)=>readQuestionsState(s).sessions.find(v=>v.id===id)
const start=(s,players=['a'],source='custom',question='独立题目')=>startQuestionsSession({players,source,question},s,100).sessionId
const ask=(s,sessionId,assistantId,onReply,signal=new AbortController().signal,index=0)=>askQuestionsAssistant({sessionId,index,assistantId,onReply,signal},s)

test('单人和三人答卷独立、相同在途答卷恢复、重新导入题包不覆盖原题',()=>{
 const s=storage();assert.deepEqual(readQuestionsState(s),{version:1,pack:null,sessions:[]});assert.equal(PRACTICE_QUESTIONS.length,5)
 const deck=Array.from({length:50},(_,i)=>`私人题目 ${i+1}`);importQuestionsPack({questions:deck},s)
 const a=start(s,['a'],'personal'),b=start(s,['b'],'personal'),both=start(s,['a','b'],'personal')
 assert.notEqual(a,b);assert.notEqual(a,both);assert.equal(start(s,['b','a'],'personal'),both)
 submitQuestionsHuman(a,0,{text:'甲的独立答案'},s)
 assert.equal(active(s,b).rounds[0].human,null);assert.equal(active(s,both).rounds[0].human,null)
 importQuestionsPack(['新版题目'],s);assert.equal(active(s,a).questions[0],deck[0]);assert.notEqual(start(s,['a'],'personal'),a)
 assert.throws(()=>start(s,['a','a'],'practice'));assert.throws(()=>start(s,['a','b','c'],'practice'))
 assert.ok(validQuestionsState(readQuestionsState(s)))
})

test('真实双盲答卷：仅发送当题，第二人无法读取第一人的答案；全员封存后显式揭晓',async()=>{
 const s=storage(),id=start(s,['a','b']);let calls=[]
 const human='HUMAN-SECRET-20261223',a='A-SECRET-20261223',b='B-SECRET-20261223'
 const onReply=async(actor,request,signal)=>{calls.push({actor,request});assert.equal(signal.aborted,false); assert.equal(request.kind,'questions');assert.equal(request.useRecent,true);assert.match(request.prompt,/独立题目/);assert.match(request.prompt,/不虚构经历/);assert.equal(request.history,undefined);assert.ok(!JSON.stringify(request).includes(human));assert.ok(!JSON.stringify(request).includes(a));assert.ok(!JSON.stringify(request).includes(b));assert.equal(visibleQuestionAnswers(active(s,id),0),null);return actor==='a'?a:b}
 await assert.rejects(()=>ask(s,id,'a',onReply),/封存/)
 submitQuestionsHuman(id,0,{text:human},s);assert.throws(()=>submitQuestionsHuman(id,0,{text:'不能覆盖'},s),/封存/)
 await assert.rejects(()=>ask(s,id,'not-member',onReply),/参与者/)
 await ask(s,id,'a',onReply);assert.equal(calls.length,1);assert.equal(visibleQuestionAnswers(active(s,id),0),null)
 assert.throws(()=>revealQuestions(id,0,s),/所有参与者/);await ask(s,id,'a',onReply);assert.equal(calls.length,1)
 await ask(s,id,'b',onReply);assert.equal(calls.length,2);assert.equal(visibleQuestionAnswers(active(s,id),0),null)
 assert.throws(()=>advanceQuestions(id,0,s),/交换/);revealQuestions(id,0,s)
 const result=visibleQuestionAnswers(active(s,id),0);assert.equal(result.human.text,human);assert.deepEqual(result.assistants.map(a=>a.text),[a,b]);assert.equal(result.assistants.length,2)
 advanceQuestions(id,0,s);assert.equal(active(s,id).index,1);assert.throws(()=>revealQuestions(id,0,s),/结束/)
 assert.notEqual(start(s,['a','b']),id)
})

test('用户和助手可独立跳过；保存真实模型返回，包括跳过原因',async()=>{
 const s=storage(),id=start(s);submitQuestionsHuman(id,0,{skipped:true,text:'不用保存草稿'},s)
 await ask(s,id,'a',async()=> '【跳过】此题缺乏可见聊天依据')
 assert.equal(visibleQuestionAnswers(active(s,id),0),null)
 revealQuestions(id,0,s);const visible=visibleQuestionAnswers(active(s,id),0);assert.equal(visible.human.skipped,true);assert.equal(visible.human.text,'');assert.equal(visible.assistants[0].skipped,true);assert.equal(visible.assistants[0].text,'【跳过】此题缺乏可见聊天依据')
})

test('模型失败不生成假答或强制跳过，重试只向缺失答卷的助手发请求；空白回复拒存',async()=>{
 const s=storage(),id=start(s,['a','b']);submitQuestionsHuman(id,0,{text:'我的答卷'},s)
 let count=0;await ask(s,id,'a',async()=>{count++;return '甲答卷'})
 await assert.rejects(()=>ask(s,id,'b',async()=>{throw Error('供应商失败')}),/供应商失败/)
 await assert.rejects(()=>ask(s,id,'b',async()=> '  '),/有效答案/)
 assert.equal(active(s,id).rounds[0].assistants.length,1);assert.throws(()=>revealQuestions(id,0,s))
 await ask(s,id,'a',async()=>{count++;return '不应重写'});assert.equal(count,1)
 await ask(s,id,'b',async()=> '乙答卷');revealQuestions(id,0,s)
 assert.deepEqual(visibleQuestionAnswers(active(s,id),0).assistants.map(a=>a.text),['甲答卷','乙答卷'])
})

test('并发同一答卷只发一次；取消或退出后迟到模型文本不写入，重试可成功',async()=>{
 const s=storage(),id=start(s);submitQuestionsHuman(id,0,{text:'我的答卷'},s)
 const controller=new AbortController();let resolve;let count=0
 const first=ask(s,id,'a',()=>{count++;return new Promise(r=>resolve=r)},controller.signal)
 await assert.rejects(()=>ask(s,id,'a',async()=>{count++;return '重复'}),/正在/)
 controller.abort();resolve('迟到的模型答卷');await assert.rejects(first,/取消/)
 assert.equal(count,1);assert.equal(active(s,id).rounds[0].assistants.length,0)
 await ask(s,id,'a',async()=>{count++;return '新回执'});assert.equal(count,2)
 revealQuestions(id,0,s);assert.equal(visibleQuestionAnswers(active(s,id),0).assistants[0].text,'新回执')
})

test('删除在途答卷后迟到结果不会复制到另一组；正常删除旧存档不触碰其他组',async()=>{
 const s=storage(),id=start(s),other=start(s,['b']);submitQuestionsHuman(id,0,{text:'甲答卷'},s)
 let resolve;const first=ask(s,id,'a',()=>new Promise(r=>resolve=r));deleteQuestionsSession(id,s);const next=start(s)
 resolve('迟到文本');await assert.rejects(first,/题目已切换/)
 assert.equal(active(s,next).rounds[0].assistants.length,0);assert.equal(active(s,other).rounds[0].assistants.length,0)
})

test('恶劣导入及坏存档不覆盖原文；形状校验拒绝未全部封存的揭晓和错误参与者',()=>{
 const s=storage();importQuestionsPack(['原题'],s);const before=s.getItem(QUESTIONS_KEY)
 for(const bad of ['{',{},[],[''],['x'.repeat(501)],Array(101).fill('题')]){assert.throws(()=>importQuestionsPack(bad,s));assert.equal(s.getItem(QUESTIONS_KEY),before)}
 const id=start(s,['a','b']);const valid=readQuestionsState(s);assert.ok(validQuestionsState(valid))
 const invalid=structuredClone(valid);invalid.sessions.find(s=>s.id===id).rounds[0].revealed=true;assert.equal(validQuestionsState(invalid),false)
 const invalid2=structuredClone(valid);invalid2.sessions.find(s=>s.id===id).rounds[0].assistants.push({assistantId:'other',text:'伪答案',skipped:false,at:0});assert.equal(validQuestionsState(invalid2),false)
 s.setItem(QUESTIONS_KEY,'损坏原文');assert.throws(()=>readQuestionsState(s),/损坏/);assert.throws(()=>start(s),/损坏/);assert.equal(s.getItem(QUESTIONS_KEY),'损坏原文')
})

test('恢复写闸、提交后等待刷新和残留 journal 禁止游戏写入，禁写时不消费模型请求',async()=>{
 const s=storage(),id=start(s);submitQuestionsHuman(id,0,{text:'我的答案'},s);const before=s.getItem(QUESTIONS_KEY)
 let calls=0;const no=async()=>{calls++;return '违规请求'};const release=acquireRestoreWriteGate()
 try{assert.throws(()=>deleteQuestionsSession(id,s),/恢复/);await assert.rejects(()=>ask(s,id,'a',no),/恢复/)}finally{release()}
 markRestoreCommittedAwaitingReload();try{assert.throws(()=>start(s,['b']),/恢复/);await assert.rejects(()=>ask(s,id,'a',no),/恢复/)}finally{clearRestoreCommittedForTests()}
 s.setItem(RESTORE_JOURNAL_KEY,'{"id":"leftover"}');assert.throws(()=>importQuestionsPack(['替换题'],s),/恢复/);await assert.rejects(()=>ask(s,id,'a',no),/恢复/);s.removeItem(RESTORE_JOURNAL_KEY)
 assert.equal(calls,0);assert.equal(s.getItem(QUESTIONS_KEY),before)
 let resolve;const first=ask(s,id,'a',()=>new Promise(r=>resolve=r));const release2=acquireRestoreWriteGate();try{resolve('迟到结果');await assert.rejects(first,/恢复/)}finally{release2()}
 assert.equal(s.getItem(QUESTIONS_KEY),before)
})

test('入口组件实际 SSR 渲染可导入/选择/恢复按钮，不自动请求或展示任何封存答卷',async()=>{
 const {createServer}=await import('vite');const React=(await import('react')).default;const {renderToStaticMarkup}=await import('react-dom/server')
 const s=storage(),old=globalThis.localStorage;globalThis.localStorage=s
 const id=start(s,['a','b']);submitQuestionsHuman(id,0,{text:'SSR-HUMAN-SECRET'},s);await ask(s,id,'a',async()=> 'SSR-A-SECRET')
 const server=await createServer({logLevel:'error',server:{middlewareMode:true},appType:'custom'})
 try{const {QuestionsGame}=await server.ssrLoadModule('/src/QuestionsGame.tsx')
 let calls=0;const markup=renderToStaticMarkup(React.createElement(QuestionsGame,{assistants:[{id:'a',name:'甲'},{id:'b',name:'乙'}],onBack(){},onReply:async()=>{calls++;return '不该调用'}}))
 assert.match(markup,/默契五十问/);assert.match(markup,/三人一起/);assert.match(markup,/导入个人题包/);assert.match(markup,/我的问答册/);assert.match(markup,/甲、乙/);assert.doesNotMatch(markup,/SSR-HUMAN-SECRET|SSR-A-SECRET/);assert.equal(calls,0)
 assert.equal(questionsRequest('测试题').prompt.includes('SSR-HUMAN-SECRET'),false)
 }finally{await server.close();if(old===undefined)delete globalThis.localStorage;else globalThis.localStorage=old}
})

test('助手自己出题并逐题追加，出题人也独立作答，题目请求不带已封存或已揭晓的答案',async()=>{
 const s=storage(),signal=new AbortController().signal
 const gen=async(id,req)=>{assert.equal(id,'b');assert.equal(req.purpose,'question');assert.equal(req.useRecent,false);return '如果一起设计一座房子，你想留下哪个角落？'}
 const {sessionId:id}=await generateQuestionsSession({players:['a','b'],assistantId:'b',onReply:gen,signal},s)
 assert.equal(active(s,id).questionAuthor,'b')
 assert.equal(active(s,id).source,'assistant')
 assert.equal(await generateQuestionsSession({players:['b','a'],assistantId:'b',onReply:()=>{throw Error('不可重复请求')},signal},s).then(x=>x.sessionId),id)
 await assert.rejects(nextGeneratedQuestion({sessionId:id,index:0,onReply:gen,signal},s),/交换/)
 submitQuestionsHuman(id,0,{text:'我的密封秘密XYZ'},s)
 await ask(s,id,'a',async()=> '甲的秘密XYZ');await ask(s,id,'b',async()=> '乙的秘密XYZ');revealQuestions(id,0,s)
 await assert.rejects(nextGeneratedQuestion({sessionId:id,index:0,onReply:gen,signal},s),/已经问过/)
 const next=await nextGeneratedQuestion({sessionId:id,index:0,onReply:async(actor,req)=>{assert.equal(actor,'b');assert.match(req.prompt,/房子/);assert.doesNotMatch(JSON.stringify(req),/秘密XYZ/);return '最想在这个角落看到什么颜色？'},signal},s)
 assert.equal(next.sessions[0].index,1);assert.equal(next.sessions[0].questions.length,2);assert.equal(next.sessions[0].rounds[1].human,null);assert.equal(next.sessions[0].rounds[0].revealed,true)
 assert.ok(validQuestionsState(next))
})
test('出题失败、取消和非参与者不创建新问答册',async()=>{
 const s=storage(),signal=new AbortController().signal
 for(const bad of ['', '这是答案', '问题？\n答案：秘密'])await assert.rejects(generateQuestionsSession({players:['a'],assistantId:'a',onReply:async()=>bad,signal},s),/有效问题/)
 await assert.rejects(generateQuestionsSession({players:['a'],assistantId:'b',onReply:async()=>{throw Error('不该调用')},signal},s),/参与|选择/)
 const controller=new AbortController()
 await assert.rejects(generateQuestionsSession({players:['a'],assistantId:'a',onReply:async()=>{controller.abort();return '什么颜色？'},signal:controller.signal},s),/取消/)
 assert.equal(readQuestionsState(s).sessions.length,0)
})
