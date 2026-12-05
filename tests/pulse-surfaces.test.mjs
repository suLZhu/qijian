import test from 'node:test'
import assert from 'node:assert/strict'
import {PULSE_POSTS,readPulseSurface,readPulseThreads,publishPulseSurface,recordPulseLock} from '../src/pulseSurfaces.mjs'

const fake=()=>{const data=new Map();return {getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),keys:()=>[...data.keys()]}}
test('status and game destinations are per assistant and idempotent, not written into memory',()=>{
 const s=fake()
 assert(publishPulseSurface('a',{type:'status',label:'靠窗',thought:'风很轻'},'t1',1000,s))
 assert(publishPulseSurface('a',{type:'game',text:'要不要来一局？'},'t1',1000,s))
 assert(!publishPulseSurface('a',{type:'status',label:'其他',thought:'重复'},'t1',1000,s))
 assert.equal(readPulseSurface('a',s).status.thought,'风很轻')
 assert.equal(readPulseSurface('a',s).game.text,'要不要来一局？')
 assert.equal(readPulseSurface('b',s).status,null)
 assert(recordPulseLock('a',1200,s))
 assert.equal(readPulseSurface('a',s).lastLockAt,1200)
 assert.equal(s.keys().length,1)
})
test('local circle stores a private pulse post without touching existing user posts or a memory key',()=>{
 const s=fake()
 const before={id:'u',text:'原来的一条',audience:null,at:'2026-12-05T00:00:00Z'}
 s.setItem(PULSE_POSTS,JSON.stringify([before]))
 const action={type:'moment',text:'晚风把信纸吹翻了',visibility:'private'}
 assert(publishPulseSurface('a',action,'t2',1000,s))
 assert(!publishPulseSurface('a',action,'t2',1000,s))
 const [post,user]=JSON.parse(s.getItem(PULSE_POSTS))
 assert.equal(post.assistantId,'a')
 assert.equal(post.nonFactual,true)
 assert.equal(post.visibility,'private')
 assert.deepEqual(user,before)
 assert.deepEqual(s.keys(),[PULSE_POSTS])
 assert(!publishPulseSurface('a',{type:'message',text:'not a surface'},'t3',1000,s))
})
test('threads are explicit unfinished items, not guessed from synthetic memories',()=>{
 const s=fake()
 s.setItem('ai-home.companionCircle.todos.v1',JSON.stringify([
  {id:'a1',assistantId:'a',text:'跟进构建',done:false},
  {id:'a2',assistantId:'a',text:'已经完成',done:true},
  {id:'b1',assistantId:'b',text:'另一位助手',done:false},
  {id:'shared',text:'记录待办',done:false},
 ]))
 assert.deepEqual(readPulseThreads('a',s).map(row=>row.id),['a1','shared'])
})
