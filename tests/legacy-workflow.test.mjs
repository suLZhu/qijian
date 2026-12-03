import test from 'node:test'
import assert from 'node:assert/strict'
import {localHandle} from '../src/localBackend.mjs'
import {legacyTaskTextPatch} from '../src/legacyTaskEdit.mjs'

test('editing an old workflow keeps the same row, owner, cadence, conversation and execution mode',async()=>{
  const saved=new Map()
  globalThis.localStorage={getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value)}
  async function call(path,method='GET',input){
    const response=await localHandle(path,{method,...(input?{body:JSON.stringify(input)}:{})})
    return [response.status,await response.json()]
  }
  const base={person:'old-owner',title:'原工作流',prompt:'原提示',runAt:'2030-12-03T01:23:44.321Z',
    intervalMinutes:20160,recurrence:'daily',conversationId:'origin-window',executionMode:'agent'}
  const [created,{task:initial}]=await call('/api/tasks','POST',base)
  assert.equal(created,201)
  const endpoint='/api/tasks/'+initial.id
  assert.equal((await call(endpoint,'PUT',{person:'different-owner',title:'无权编辑'}))[0],404)
  assert.equal((await call(endpoint,'PUT',{person:base.person,prompt:'  '}))[0],400)
  const [updated,{task}]=await call(endpoint,'PUT',{person:base.person,title:'  新名称 ',prompt:' 新提示 '})
  assert.equal(updated,200)
  assert.equal(task.title,'新名称')
  assert.equal(task.prompt,'新提示')
  const preserve=['id','person','run_at','interval_minutes','recurrence','conversation_id','execution_mode','status','last_error','last_run_at','created_by','created_at','temporary']
  assert.deepEqual(Object.fromEntries(preserve.map(k=>[k,task[k]])),Object.fromEntries(preserve.map(k=>[k,initial[k]])))
  assert.equal((await call(endpoint,'PUT',{person:base.person,status:'paused'}))[0],200)
  const [_,list]=await call('/api/tasks?person='+base.person)
  assert.deepEqual(list.tasks.map(row=>[row.id,row.status]),[[initial.id,'paused']])
  assert.equal((await call(endpoint,'DELETE',{person:'different-owner'}))[0],404)
  assert.equal((await call(endpoint,'DELETE',{person:base.person}))[0],200)
  assert.deepEqual((await call('/api/tasks?person='+base.person))[1].tasks,[])
})

test('legacy edit validator patches only permitted fields and rejects malformed input',()=>{
  const row={title:'原名',prompt:'原提示'}
  assert.deepEqual(legacyTaskTextPatch(row,{person:'other',title:' 原名 ',recurrence:'daily'}),{})
  assert.deepEqual(legacyTaskTextPatch(row,{title:'新名',prompt:'新提示'}),{title:'新名',prompt:'新提示'})
  for(const input of [{title:null},{prompt:123},{title:'x'.repeat(161)},{prompt:'\n'}])
    assert.throws(()=>legacyTaskTextPatch(row,input),error=>error.status===400)
})
