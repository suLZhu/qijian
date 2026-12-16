import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readSugarJar,removeSugarCard,saveSugarCard} from '../src/sugarJar.mjs'

const store=()=>{const rows=new Map();return {getItem:k=>rows.get(k),setItem:(k,v)=>rows.set(k,v)}}
const html='<style>main{animation:fade 2s}</style><main>看糖</main><script>neverRun()</script>'
test('assistant scopes isolate cards and edits, without a password',()=>{
 const storage=store()
 const row=saveSugarCard(storage,'yan',{kind:'html',source:html})
 assert.equal(row.title,'HTML 动画')
 assert.equal(row.source,html)
 assert.deepEqual(readSugarJar(storage,'shuo'),[])
 assert.throws(()=>saveSugarCard(storage,'shuo',{...row,title:'越权'}),/不在当前/)
 assert.equal(removeSugarCard(storage,'shuo',row.id),false)
 const updated=saveSugarCard(storage,'yan',{...row,title:'小动画'})
 assert.equal(updated.id,row.id);assert.equal(updated.title,'小动画')
 assert.equal(removeSugarCard(storage,'yan',row.id),true)
 assert.deepEqual(readSugarJar(storage,'yan'),[])
})
test('duplicate content is idempotent and limits do not delete existing cards',()=>{
 const storage=store()
 const row=saveSugarCard(storage,'yan',{kind:'html',source:html})
 assert.equal(row.id,saveSugarCard(storage,'yan',{kind:'html',source:html}).id)
 assert.throws(()=>saveSugarCard(storage,'yan',{kind:'code',source:'x'.repeat(40001)}),/40000/)
 for(let i=0;i<35;i++)saveSugarCard(storage,'yan',{kind:'code',source:String(i)})
 assert.throws(()=>saveSugarCard(storage,'yan',{kind:'code',source:'overflow'}),/最多 36/)
 assert.equal(readSugarJar(storage,'yan').length,36)
 assert(readSugarJar(storage,'yan').some(x=>x.id===row.id))
})
