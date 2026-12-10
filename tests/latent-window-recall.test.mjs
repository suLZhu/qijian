import test from 'node:test'
import assert from 'node:assert/strict'
import {createLatentWindowRecall,LATENT_OPENINGS_KEY,successfulLatentOpening} from '../src/latentWindowRecall.mjs'

const route={id:'latent-fixture',person:'assistant-a',name:'latent_session_start'}
const good={content:[{type:'text',text:'fixture-private-recall'}]}
const memory=()=>{const m=new Map();return {getItem:key=>m.get(key),setItem:(key,v)=>m.set(key,v)}}

test('only an actual Latent opening is deduplicated and no memory text is saved',()=>{
 const storage=memory()
 const window=createLatentWindowRecall(storage,'assistant-a','window-a')
 assert.equal(window.begin({...route,name:'latent_search'}),null)
 assert.equal(window.begin({...route,name:'latent_append'}),null)
 assert.equal(window.begin(route),true)
 assert.equal(window.begin(route),false)
 assert.equal(window.completed(route),false)
 window.finish(route,good)
 assert.equal(window.completed(route),true)
 assert.equal(createLatentWindowRecall(storage,'assistant-a','window-a').begin(route),false)
 assert.equal(createLatentWindowRecall(storage,'assistant-a','window-b').begin(route),true)
 assert.equal(createLatentWindowRecall(storage,'assistant-a','window-a').begin({...route,id:'other-service'}),true)
 assert.equal(createLatentWindowRecall(storage,'assistant-b','window-a').begin({...route,person:'assistant-b'}),true)
 assert.doesNotMatch(storage.getItem(LATENT_OPENINGS_KEY),/fixture-private-recall/)
})

test('error and empty returns do not consume next-turn recovery',()=>{
 const storage=memory(),window=createLatentWindowRecall(storage,'assistant-a','window-failed')
 assert.equal(window.begin(route),true)
 for(const result of [null,{isError:true,...good},{ok:false,...good},{content:[{type:'text',text:'  '}]},{content:[]}]){
   assert.equal(successfulLatentOpening(result),false)
   window.finish(route,result)
   assert.equal(window.completed(route),false)
 }
 assert.equal(window.begin(route),false)
 assert.equal(createLatentWindowRecall(storage,'assistant-a','window-failed').begin(route),true)
})
