import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import ts from 'typescript'
import vm from 'node:vm'
import {normalizeMiniPhone,applyMiniPhoneOperation} from '../src/miniPhone.mjs'
import {readSugarJar,saveSugarCard,runSugarJarTool,sugarJarToolSchema} from '../src/sugarJar.mjs'
import {acquireRestoreWriteGate,markRestoreCommittedAwaitingReload,clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'
import {runCandyTool,normalizeCandyState,CANDY_KEY} from '../src/candyCabinet.mjs'
import {collectBackupLocal,makeBackupEnvelope,localKeysForRestore} from '../src/backups.mjs'
import {scopeAssistantBackup} from '../src/backupAssistant.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {phoneLayoutKey} from '../src/phoneGrid.mjs'
import {widgetStorageKey} from '../src/widgetContext.mjs'
import {createChatToolMountPlan} from '../src/chatToolMountPlan.mjs'
import {readWebPage} from '../src/webRead.mjs'
import {circleRowContextText} from '../src/circleAttachments.mjs'
const A='assistant-aaaa',B='assistant-bbbb',C='assistant-cccc',people=[{id:A},{id:B}]
const store=(obj={})=>{const m=new Map(Object.entries(obj));return {get length(){return m.size},key:i=>[...m.keys()][i],getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}}
const sugarKey='ai-home.sugarJar.v1.'+A
const conversations='ai-home.conversations'
test('房间换主人不带走前任积木，原主人回归恢复原房间',()=>{
 let state=normalizeMiniPhone(null,people)
 state=applyMiniPhoneOperation(state,A,{operation:'add_note',text:'A-only'}).state
 state=normalizeMiniPhone(JSON.stringify(state),[{id:C},{id:B}])
 assert.equal(state.spaces.space_1.assistantId,C);assert.deepEqual(state.spaces.space_1.items,[])
 state=applyMiniPhoneOperation(state,C,{operation:'add_note',text:'C-only'}).state
 state=normalizeMiniPhone(JSON.stringify(state),people)
 assert.equal(state.spaces.space_1.assistantId,A);assert.equal(state.spaces.space_1.items[0].props.text,'A-only')
 assert.equal(state.detachedSpaces[C].items[0].props.text,'C-only')
})
test('拒绝幽灵组件与另一位的 ref，嵌套文件夹也检查',()=>{
 const state=normalizeMiniPhone(null,people),widgets=[{id:'mine',title:'A'}]
 for(const item of [{type:'widget',props:{variant:'app',refId:'other'}},{type:'icon',props:{action:{kind:'app',target:'other'}}},{type:'folder',props:{children:[{id:'child',type:'widget',props:{variant:'app',refId:'other'}}]}}])assert.throws(()=>applyMiniPhoneOperation(state,A,{operation:'upsert_item',item},{widgets}),/不在你自己的桌面/)
 const r=applyMiniPhoneOperation(state,A,{operation:'upsert_item',item:{type:'widget',props:{variant:'app',refId:'mine'}}},{widgets});assert.equal(r.result.ok,true)
})
test('糖罐损坏不覆盖、恢复中的写入和提交后旧页面写入明确拒绝',()=>{
 const s=store({[sugarKey]:'[broken'});assert.throws(()=>readSugarJar(s,A),/原数据已保留/);assert.throws(()=>saveSugarCard(s,A,{source:'new',kind:'code'}),/原数据已保留/);assert.equal(s.getItem(sugarKey),'[broken')
 s.removeItem(sugarKey);const release=acquireRestoreWriteGate();try{assert.throws(()=>saveSugarCard(s,A,{source:'new',kind:'code'}),/恢复/)}finally{release()}
 markRestoreCommittedAwaitingReload();try{assert.throws(()=>saveSugarCard(s,A,{source:'new',kind:'code'}),/刷新/)}finally{clearRestoreCommittedForTests()}
 assert.equal(s.getItem(sugarKey),null)
})
test('代码糖罐工具保存/分段读取，只能读取本助手，糖果柜不误挂',()=>{
 const s=store(),source='\\'.repeat(4000)+'END';const saved=runSugarJarTool(s,A,{operation:'save',kind:'code',source})
 let offset=0,joined='';do{const part=runSugarJarTool(s,A,{operation:'get',id:saved.id,offset});joined+=part.source;offset=part.nextOffset}while(offset!==null)
 assert.equal(joined,source);assert.throws(()=>runSugarJarTool(s,B,{operation:'get',id:saved.id}),/不在自己/)
 const names=['candy_collect','phone_widget_mount','mini_phone_desktop','web_read'].map(name=>({type:'function',function:{name,description:name,parameters:{type:'object'}}}));names.push(sugarJarToolSchema())
 let plan=createChatToolMountPlan(names,{text:'把这个代码存进糖罐'}).selectedIds();assert(plan.includes('sugar_jar'));assert(!plan.includes('candy_collect'))
 plan=createChatToolMountPlan(names,{text:'帮我新建一个记账本'}).selectedIds();assert(plan.includes('phone_widget_mount'))
 plan=createChatToolMountPlan(names,{text:'帮我查看Git仓库源码'}).selectedIds();assert(plan.includes('web_read'))
 assert(!createChatToolMountPlan(names,{text:'哈哈哈哈'}).selectedIds().includes('web_read'))
})
test('两助手并发做糖、真实快照与背面感想都留下；同幂等键不重复',async()=>{
 let raw=null;const run=(owner,note,key)=>runCandyTool('candy_collect',{messageId:owner, newJar:{name:'我的糖罐'},note,idempotencyKey:key},{assistantId:owner,load:()=>raw,save:async v=>{await new Promise(r=>setTimeout(r,10));raw=v},resolveMessage:async()=>{await new Promise(r=>setTimeout(r,10));return {messageId:owner,conversationId:'conv',senderId:'user',senderName:'user',role:'user',text:owner+' exact quote',at:'2026-12-22T10:00:00Z',source:'private'}}})
 const [a,b]=await Promise.all([run(A,'A note','same'),run(B,'B note','same')]);assert(a.ok&&b.ok);assert((await run(A,'ignored','same')).duplicate)
 const {state}=normalizeCandyState(raw);for(const [id,note] of [[A,'A note'],[B,'B note']]){assert.equal(state.cabinets[id].candies.length,1);const candy=state.cabinets[id].candies[0];assert.equal(candy.note,note);assert.equal(candy.snapshot.text,id+' exact quote')}
})
test('聊天分项备份带本人引用组件和糖纸，恢复不串另一位且不删未引用组件',async()=>{
 const layout=(...ids)=>JSON.stringify({schemaVersion:1,kind:'desktop',items:ids.map(id=>({id,type:'custom',size:'2×2',x:0,y:0,hidden:false,state:{title:id,config:{html:'<p>'+id+'</p>'}}}))})
 const aKey=phoneLayoutKey(A),bKey=phoneLayoutKey(B),wKey=widgetStorageKey(A,'app-a'),sharedKey=widgetStorageKey(A,'app-a:shared'),other=widgetStorageKey(B,'app-b')
 const s=store({[conversations]:JSON.stringify({[A]:[{id:'conv-a',messages:[{role:'assistant',content:'embed',attachments:[{type:'application/x-qijian-widget',widgetId:'app-a'}]}]}],[B]:[]}),[aKey]:layout('app-a','unreferenced'),[bKey]:layout('app-b'),[wKey]:'{"score":35}',[sharedKey]:'{"score":4}',[sharedKey+'.interactive.grant']:'shared-secret',[wKey+'.interactive.grant']:'secret',[other]:'{"score":99}',[CANDY_KEY]:JSON.stringify({version:1,cabinets:{[A]:{marker:'A note'},[B]:{marker:'B original'}}})})
 const payload=scopeAssistantBackup(makeBackupEnvelope('chat',collectBackupLocal(s,'chat')),'chat',A,{exporting:true})
 const local=localKeysForRestore(payload,'chat');assert.equal(JSON.parse(local[aKey]).items[0].id,'app-a');assert.equal(JSON.parse(local[aKey]).items.length,1);assert.equal(local[wKey],'{"score":35}');assert.equal(local[sharedKey],'{"score":4}');assert(!local[sharedKey+'.interactive.grant']);assert(!local[bKey]&&!local[other]&&!local[wKey+'.interactive.grant']);assert.deepEqual(Object.keys(JSON.parse(local[CANDY_KEY]).cabinets),[A])
 const dest=store({[aKey]:layout('newer-unrelated'),[bKey]:layout('keep-b'),[other]:'{"score":77}',[CANDY_KEY]:JSON.stringify({version:1,cabinets:{[B]:{marker:'B keep'}}})})
 try{await executeBackupRestore({storage:dest,local,chatAssistant:A,applyIndexed:async()=>async()=>{},syncServer:async()=>{}})}finally{clearRestoreCommittedForTests()}
 assert.deepEqual(JSON.parse(dest.getItem(aKey)).items.map(x=>x.id),['newer-unrelated','app-a']);assert.equal(dest.getItem(wKey),'{"score":35}');assert.equal(dest.getItem(sharedKey),'{"score":4}');assert.deepEqual(JSON.parse(dest.getItem(CANDY_KEY)).cabinets,{[B]:{marker:'B keep'},[A]:{marker:'A note'}});assert.equal(dest.getItem(bKey),layout('keep-b'));assert.equal(dest.getItem(other),'{"score":77}')
 const old=scopeAssistantBackup(makeBackupEnvelope('chat',{[conversations]:JSON.stringify({[A]:[]})}),'chat',A);assert(!Object.hasOwn(old.data.local,CANDY_KEY));assert(!Object.hasOwn(old.data.local,aKey))
})
test('GitHub 上游分支目录 README 403 不伪装为空；partial 首轮重试不复用错误',async()=>{
 let calls=0;const fetchImpl=async url=>{calls++;return String(url).endsWith('/repos/qa/partial-test')?Response.json({full_name:'qa/partial-test',default_branch:'main'}):new Response('rate limit',{status:403})}
 const data=await readWebPage('https://github.com/qa/partial-test',{fetchImpl});assert.equal(data.partial,true);assert.match(data.markdown,/读取失败：.*HTTP 403/);assert.doesNotMatch(data.markdown,/没有 README/);const before=calls;await readWebPage('https://github.com/qa/partial-test',{fetchImpl});assert(calls>before)
})
test('真实收藏入口拒绝系统生成和工作流折叠消息',async()=>{
 const src='async function resolveCandySnapshot'+readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8').split('function resolveCandySnapshot')[1].split('// 卡片点选')[0]
 const js=ts.transpileModule(src,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText
 const resolver=vm.runInNewContext(js+'\nresolveCandySnapshot',{readFrozenRecall:async()=>({conversations:{[A]:[{id:'old',messages:[{id:'coldfake',role:'user',content:'假话',nonFactual:true},{id:'coldreal',role:'user',content:'冷包真话'}]}]}}),circleRowContextText,readCircleRows:()=>({rows:[{id:'gerror',authorId:B,text:'假群聊',nonFactual:true},{id:'goodgroup',authorId:B,text:'群里真话'}],conversationId:'circle:["'+A+'","'+B+'"]'})})
 const conv={[A]:[{id:'s',messages:[{id:'error',role:'assistant',content:'假报错',nonFactual:true},{id:'folded',role:'assistant',content:'工作流标记',workflowFolded:true},{id:'real',role:'user',content:'真话'}]}]}
 const get=id=>resolver(A,people,conv,{messageId:id,conversationId:'',quote:''})
 assert.equal(await get('error'),null);assert.equal(await get('folded'),null);assert.equal(await get('gerror'),null);assert.equal((await get('real')).text,'真话');assert.equal((await get('goodgroup')).text,'群里真话');assert.equal(await get('coldfake'),null);assert.equal((await get('coldreal')).text,'冷包真话')
})
