import { afterEach as afterTestPage } from 'node:test'
import { clearRestoreCommittedForTests as simulatePageReload } from '../src/restoreWriteGate.mjs'
afterTestPage(simulatePageReload)
import test from 'node:test'
import assert from 'node:assert/strict'
import {HOME_PHRASE_FAILURE_RETRY_MS,HOME_PHRASE_ROTATION_MS,currentHomePhrase,nextHomePhraseRefresh,parseHomePhrases} from '../src/homePhrases.mjs'
import {claimHomePhraseRefresh,configureHomePhraseDeck,finishHomePhraseRefresh,releaseHomePhraseRefresh,PULSE_SURFACE_STORAGE_KEY,publishPulseSurface,readPulseSurface} from '../src/pulseSurfaces.mjs'
import {collectBackupLocal} from '../src/backups.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'

const storage=()=>{
 const data=new Map()
 return {get length(){return data.size},key:i=>[...data.keys()][i],getItem:key=>data.get(key)??null,setItem:(key,value)=>data.set(key,value),removeItem:key=>data.delete(key)}
}
const examples=['星星落得慢一点。','窗边留一寸光。','杯底留着一点暖。','听见一页纸翻过去。','先把风留在窗外。','风在叶间打个转。']
const day=86_400_000, start=Date.UTC(2026,11,9)

test('accept only a complete unique batch of 6–12 brief lines',()=>{
 assert.deepEqual(parseHomePhrases('```json\n'+JSON.stringify({phrases:examples})+'\n```'),examples)
 assert.deepEqual(parseHomePhrases(examples.slice(0,5)),[])
 assert.equal(parseHomePhrases(Array.from({length:13},(_,i)=>String(i))).length,12)
 assert.deepEqual(parseHomePhrases([...examples.slice(1),examples.at(-1)]),[])
 assert.deepEqual(parseHomePhrases([...examples.slice(1),'太'.repeat(43)]),[])
 assert.deepEqual(parseHomePhrases([...examples.slice(1),null]),[])
})

test('shuffle stays stable within a slot and changes locally without repeating adjacent lines',()=>{
 const deck={enabled:true,authoredAt:start,phrases:examples}
 const sequence=examples.map((_,i)=>currentHomePhrase(deck,'a',start+i*HOME_PHRASE_ROTATION_MS))
 assert.equal(new Set(sequence).size,examples.length)
 assert.deepEqual(new Set(sequence),new Set(examples))
 assert.equal(currentHomePhrase(deck,'a',start+HOME_PHRASE_ROTATION_MS-1),sequence[0])
 assert.notEqual(sequence.at(-1),currentHomePhrase(deck,'a',start+examples.length*HOME_PHRASE_ROTATION_MS))
 assert.equal(currentHomePhrase({...deck,enabled:false},'a',start),'')
})

test('explicit per-assistant settings, default seven days, retry backoff and stale results',()=>{
 const local=storage()
 assert.equal(claimHomePhraseRefresh('a',start,local),0)
 assert(configureHomePhraseDeck('a',{enabled:true},local))
 const claim=claimHomePhraseRefresh('a',start,local)
 assert(claim>start)
 assert.equal(claimHomePhraseRefresh('a',start+1,local),0)
 assert.equal(claimHomePhraseRefresh('b',start,local),0)
 assert(finishHomePhraseRefresh('a',claim,examples,start+1,local))
 assert.equal(nextHomePhraseRefresh(readPulseSurface('a',local).phrases),start+1+7*day)
 assert.equal(claimHomePhraseRefresh('a',start+2,local),0)
 assert(configureHomePhraseDeck('a',{refreshDays:3},local))
 const due=start+1+3*day
 const second=claimHomePhraseRefresh('a',due,local)
 assert(second>due)
 assert(!finishHomePhraseRefresh('a',second,['太短的批次'],due+1,local))
 assert.deepEqual(readPulseSurface('a',local).phrases.phrases,examples)
 assert.equal(claimHomePhraseRefresh('a',due+1,local),0)
 assert(!finishHomePhraseRefresh('a',claim,examples,due+1,local))
 assert(configureHomePhraseDeck('a',{enabled:false},local))
 assert(!finishHomePhraseRefresh('a',second,examples,due+1,local))
 assert(configureHomePhraseDeck('a',{enabled:true},local))
 const third=claimHomePhraseRefresh('a',due+2,local)
 assert(third>second)
 assert(!finishHomePhraseRefresh('a',second,examples,due+3,local))
 assert.equal(readPulseSurface('b',local).phrases,undefined)
})

test('existing whole backup preserves phrases and other surface fields without sharing them via memory-only backups',async()=>{
 const local=storage()
 assert(configureHomePhraseDeck('a',{enabled:true,refreshDays:14},local))
 const claim=claimHomePhraseRefresh('a',start,local)
 assert(finishHomePhraseRefresh('a',claim,examples,start,local))
 assert(publishPulseSurface('a',{type:'status',label:'窗边听风',thought:'不会被短语覆盖'},'turn',start,local))
 assert.deepEqual(collectBackupLocal(local,'memory'),{})
 const expected=readPulseSurface('a',local)
 const full=collectBackupLocal(local,'full')
 assert(Object.hasOwn(full,PULSE_SURFACE_STORAGE_KEY))
 local.removeItem(PULSE_SURFACE_STORAGE_KEY)
 await executeBackupRestore({storage:local,local:full,applyIndexed:async()=>()=>{},syncServer:async()=>{}})
 assert.deepEqual(readPulseSurface('a',local),expected)
 assert.equal(readPulseSurface('b',local).phrases,undefined)
})

test('salvage common model output shapes instead of rejecting the whole batch',()=>{
 assert.deepEqual(parseHomePhrases([{type:'text',text:JSON.stringify({phrases:examples})}]),examples)
 assert.deepEqual(parseHomePhrases(examples.map((p,i)=>(i+1)+'. '+p).join('\n')),examples)
 assert.deepEqual(parseHomePhrases('<think>想想</think>'+JSON.stringify({phrases:examples})+'\n希望你喜欢'),examples)
 assert.deepEqual(parseHomePhrases(examples.map(text=>({text}))),examples)
 assert.deepEqual(parseHomePhrases([...examples,'太'.repeat(43),examples[0],null]),examples)
})

test('failed refresh retries after short backoff, not hours-long claim lockout',()=>{
 const local=storage()
 assert(configureHomePhraseDeck('a',{enabled:true},local))
 const claim=claimHomePhraseRefresh('a',start,local)
 assert(claim>start&&claim-start<=2*60_000)
 // Request threw / timed out: release into short backoff.
 assert(releaseHomePhraseRefresh('a',claim,start+1000,local))
 assert.equal(claimHomePhraseRefresh('a',start+2000,local),0)
 const second=claimHomePhraseRefresh('a',start+1000+HOME_PHRASE_FAILURE_RETRY_MS,local)
 assert(second>start)
 // Unusable batch: same short backoff, old phrases kept, stale claim cannot release.
 assert(!finishHomePhraseRefresh('a',second,'不是短语',start+2000+HOME_PHRASE_FAILURE_RETRY_MS,local))
 assert.equal(nextHomePhraseRefresh(readPulseSurface('a',local).phrases),
   start+2000+HOME_PHRASE_FAILURE_RETRY_MS+HOME_PHRASE_FAILURE_RETRY_MS)
 assert(!releaseHomePhraseRefresh('a',second,start+3000+HOME_PHRASE_FAILURE_RETRY_MS,local))
 const third=claimHomePhraseRefresh('a',start+2000+2*HOME_PHRASE_FAILURE_RETRY_MS,local)
 assert(finishHomePhraseRefresh('a',third,examples,start+3000+2*HOME_PHRASE_FAILURE_RETRY_MS,local))
})

test('恢复提交待刷新窗口：生活面写入被拒，刷新后恢复', async () => {
  const { markRestoreCommittedAwaitingReload } = await import('../src/restoreWriteGate.mjs')
  const local = storage()
  markRestoreCommittedAwaitingReload()
  try {
    assert.equal(publishPulseSurface('a', { type: 'status', label: '旧页', thought: '不应落盘。' }, 'committed-window', start, local), false)
    assert.equal(readPulseSurface('a', local).status, null)
  } finally { simulatePageReload() }
  assert.equal(publishPulseSurface('a', { type: 'status', label: '新页', thought: '刷新后可写。' }, 'after-reload', start, local), true)
})
