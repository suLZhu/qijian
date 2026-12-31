import {test} from 'node:test'
import assert from 'node:assert/strict'
import {blankMemoryState,runMemoryTool,restoreRecord,sessionStartContext,searchRecords,mergeCoreStates,normalizeMemoryState} from '../src/memoryCore.mjs'
const ctx=(mid='u1')=>({by:'a',anchor:{conversationId:'c',messageId:mid}})
function run(state,name,args,mid){return runMemoryTool(state,name,args,ctx(mid))}
test('withdrawn fact cannot return to current through assistant cleanup and user restore (including legacy trash)',()=>{
 const old=run(blankMemoryState(),'memory_append',{text:'用户暗号是314159'})
 const withdrawn=run(old.state,'memory_correct',{id:old.result.id,reason:'用户撤回'},'u2')
 const trash=run(withdrawn.state,'memory_cleanup',{id:old.result.id})
 assert.equal(trash.state.records[0].state,'retracted')
 const persisted=normalizeMemoryState(JSON.parse(JSON.stringify({...trash.state,records:trash.state.records.map(r=>({...r,state:'trashed',preTrashState:'retracted'}))})))
 for(const value of [persisted, {...persisted,records:persisted.records.map(({preTrashState,...row})=>row)}]){
  const restored=restoreRecord(value,old.result.id).state
  assert.equal(restored.records[0].state,'retracted')
  assert.deepEqual(searchRecords(restored,{query:'314159'}),[])
  assert.equal(mergeCoreStates(restored,old.state).records[0].state,'retracted')
 }
})
test('superseded fact remains historical; normal archived and current trash restores original state',()=>{
 const old=run(blankMemoryState(),'memory_append',{text:'编号314159'})
 const changed=run(old.state,'memory_supersede',{id:old.result.id,text:'编号271828'},'u2')
 const trash=run(changed.state,'memory_cleanup',{id:old.result.id})
 assert.equal(trash.state.records.find(r=>r.id===old.result.id).state,'superseded')
 const legacy={...trash.state,records:trash.state.records.map(({preTrashState,supersededBy,...row})=>row.id===old.result.id?{...row,state:'trashed'}:row)}
 assert.equal(restoreRecord(legacy,old.result.id).record.state,'superseded')
 for(const state of ['current','archived','candidate']){
  const original={...old.state,records:[{...old.state.records[0],state}]}
  const removed=run(original,'memory_cleanup',{id:old.result.id})
  assert.equal(restoreRecord(removed.state,old.result.id).record.state,state==='candidate'?'current':state)
 }
})
test('same-text supersede updates real currentState and anchor; unchanged does not pretend saved',()=>{
 const old=run(blankMemoryState(),'memory_append',{text:'编号314159',currentState:'可用'})
 const updated=run(old.state,'memory_supersede',{id:old.result.id,text:'编号314159',currentState:'已停用'},'u2')
 assert.equal(updated.result.saved,true)
 assert.equal(updated.state.records[0].currentState,'已停用')
 assert.equal(updated.result.anchor.messageId,'u2')
 const same=run(updated.state,'memory_supersede',{id:old.result.id,text:'编号314159',currentState:'已停用'},'u3')
 assert.equal(same.result.unchanged,true);assert.equal(same.result.saved,false)
})
test('session context does not reassert corrected number from old thread, retains unrelated exact/similar number clues',()=>{
 const old=run(blankMemoryState(),'memory_append',{text:'用户暗号是314159'})
 let s=run(old.state,'memory_thread_close',{text:'上次聊到用户的暗号是314159'}).state
 s=run(s,'memory_unresolved',{action:'add',text:'快递编号314159还没到'}).state
 s=run(s,'memory_unresolved',{action:'add',text:'暗号3141599属于别的游戏'}).state
 s=run(s,'memory_unresolved',{action:'add',text:'用户暗号是314159'}).state
 const corrected=run(s,'memory_correct',{id:old.result.id,text:'用户暗号是271828'},'u2')
 const brief=sessionStartContext(corrected.state,{lean:true})
 assert.ok(brief.includes('用户暗号是271828'))
 assert.ok(!brief.includes('用户的暗号是314159'))
 assert.ok(!brief.includes('用户暗号是314159'))
 assert.ok(brief.includes('快递编号314159'))
 assert.ok(brief.includes('暗号3141599'))
 assert.equal(corrected.state.threads.length,1)
 assert.equal(corrected.state.unresolved.length,3)
 const id=corrected.state.records.find(r=>r.state==='current').id
 assert.ok(!sessionStartContext(corrected.state,{excludeRecentIds:[id]}).includes('用户暗号是271828'))
})
