import test from 'node:test'
import assert from 'node:assert/strict'
import { applyMomentReaction, momentForAssistant, parseMomentReaction } from '../src/circleMoments.mjs'
import { PULSE_POSTS, publishPulseSurface } from '../src/pulseSurfaces.mjs'

function storage(posts){
  const map=new Map([[PULSE_POSTS,JSON.stringify(posts)]])
  return {getItem:key=>map.get(key)||null,setItem:(key,value)=>map.set(key,String(value)),
    posts:()=>JSON.parse(map.get(PULSE_POSTS))}
}
test('Moments passes only the addressed post and its photo to allowed assistants',()=>{
  const post={id:'photo',text:'图文',audience:'a',photo:'data:image/jpeg;base64,YWJj'}
  const s=storage([post,{id:'elsewhere',text:'不可混入',audience:null}])
  assert.equal(momentForAssistant('photo','b',s),null)
  assert.deepEqual(momentForAssistant('photo','a',s),{...post,hasPhoto:true})
  assert.equal(momentForAssistant('missing','a',s),null)
  assert.equal(publishPulseSurface('a',{type:'moment',visibility:'private',text:'自主生活'},'turn',Date.now(),s),true)
  assert.equal(momentForAssistant(s.posts()[0].id,'b',s),null)
})
test('Moment interactions are independent and idempotent, never resurrect a removed post',()=>{
  const post={id:'1',text:'动态',audience:null,liked:true,comments:['用户评论']}
  const s=storage([post])
  const [a,b]=['a','b'].map(id=>momentForAssistant('1',id,s))
  const reaction=parseMomentReaction('```json\n{"like":true,"comment":"不错"}\n```')
  assert.equal(applyMomentReaction(a,'a',reaction,s),true)
  assert.equal(applyMomentReaction(a,'a',reaction,s),false)
  assert.equal(applyMomentReaction(b,'b',{like:false,comment:'看到啦'},s),true)
  assert.deepEqual(s.posts(),[{...post,assistantLikes:['a'],assistantComments:[{assistantId:'a',text:'不错'},{assistantId:'b',text:'看到啦'}]}])
  const c=momentForAssistant('1','c',s)
  s.setItem(PULSE_POSTS,JSON.stringify([{...post,audience:'a'}]))
  assert.equal(applyMomentReaction(c,'c',reaction,s),false)
  s.setItem(PULSE_POSTS,'[]')
  assert.equal(applyMomentReaction(c,'c',reaction,s),false)
  assert.deepEqual(s.posts(),[])
})
test('Model interaction payloads do not become unbounded text or spoofed identities',()=>{
  assert.equal(parseMomentReaction('任意文本'),null)
  assert.deepEqual(parseMomentReaction('{"like":"true","comment":""}'),{like:false,comment:''})
  assert.deepEqual(parseMomentReaction('{"like":true,"assistantId":"冒名","comment":" 一行\u005cn下一句 " }'),{like:true,comment:'一行 下一句'})
})
