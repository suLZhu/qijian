import 'fake-indexeddb/auto'
import test from 'node:test'
import assert from 'node:assert/strict'
const storage=new Map()
globalThis.localStorage={getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,String(v)),removeItem:k=>storage.delete(k),key:i=>[...storage.keys()][i]??null,get length(){return storage.size}}
import {detectRepeatedMentions,isNoisePhrase,applyRepeatedMentionWeights,cleanupRepeatedMentions,
  listRepeatedMentionCandidates,listRepeatedMentionActiveLegacy,decideRepeatedMentionCandidate,
  formatRepeatedMentionPush,repeatWeightFor} from '../src/repeatedMentions.mjs'
import {memoryTransaction,restoreLocalMemories} from '../src/memoryDatabase.mjs'
import {selectMemoryRecall} from '../src/memoryRecall.mjs'

const convs=[
 {id:'w1',title:'一月',messages:[{id:'m1',role:'user',at:'2026-01-05T10:00:00Z',content:'我外婆做的桂花糯米藕最好吃，过年一定要吃'}]},
 {id:'w2',title:'三月',archived:true,messages:[{id:'m2',role:'user',at:'2026-03-02T10:00:00Z',content:'又想起外婆的桂花糯米藕了，甜甜的'}]},
 {id:'w3',title:'五月',messages:[
   {id:'m3',role:'user',at:'2026-05-01T10:00:00Z',content:'今年中秋还想吃桂花糯米藕，配热茶'},
   {id:'m4',role:'assistant',at:'2026-05-01T10:01:00Z',content:'桂花糯米藕听起来不错'},
   {id:'m5',role:'user',at:'2026-05-02T10:00:00Z',content:'我的密码是桂花糯米藕相关的，不要记'},
 ]},
 {id:'wp',title:'私密',privacyLevel:'L3_intimate',messages:[{id:'m6',role:'user',at:'2026-06-01T10:00:00Z',content:'桂花糯米藕是我们的秘密暗号'}]},
]
const noiseConvs=[1,2,3].map(i=>({id:'n'+i,messages:[{id:'n'+i+'m',role:'user',
  at:'2026-0'+i+'-01T10:00:00Z',content:'哈啊哈哈嘻嘻嘻嘻，怎么这么好笑，太开心了，嗯嗯嗯嗯'}]}))

test('语气词/笑声/情绪词拦截，真实事情保留',()=>{
  for(const phrase of ['哈啊哈哈','嘻嘻嘻嘻','哈哈哈哈','嗯嗯嗯嗯','啊啊啊啊','怎么这么','太开心了','好难过啊','笑死我了'])
    assert.equal(isNoisePhrase(phrase),true,phrase)
  for(const phrase of ['桂花糯米藕','小手机页面','喜欢桂花糯米藕','外婆做的藕'])
    assert.equal(isNoisePhrase(phrase),false,phrase)
  assert.deepEqual(detectRepeatedMentions(noiseConvs),[])
  const topics=detectRepeatedMentions(convs)
  assert.ok(topics.length,JSON.stringify(topics))
  assert.ok(topics[0].phrase.includes('桂花糯米藕'),topics[0].phrase)
  assert.equal(topics[0].mentions,3)
  assert.deepEqual(topics[0].anchors.map(a=>a.messageId),['m1','m2','m3'])
  assert.equal(repeatWeightFor(3),0.12)
  assert.equal(repeatWeightFor(99),0.6)
})

const seed=(person,rows)=>restoreLocalMemories(JSON.stringify(rows.map(row=>({person,...row}))))

test('只给已有记忆加权，不生成候选；存量碎片（含已生效纯碎片）批量拒绝+墓碑，实质内容保留',async()=>{
  const person='repeated-weight'
  await seed(person,[
    {id:'real',title:'外婆的桂花糯米藕',content:'用户很喜欢外婆做的桂花糯米藕，过年中秋都想吃。',keywords:'桂花糯米藕',lifecycle:'active',createdBy:'model',createdAt:'2026-01-06T00:00:00Z',updatedAt:'2026-01-06T00:00:00Z'},
    {id:'junk-candidate',title:'反复提及：哈啊哈哈',content:'哈啊哈哈',keywords:'哈啊哈哈,反复提及',lifecycle:'candidate',createdBy:'system',createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z'},
    {id:'junk-active',title:'反复提及：小手机页面',content:'小手机页面',keywords:'小手机页面,反复提及',lifecycle:'active',createdBy:'system',createdAt:'2026-12-02T00:00:00Z',updatedAt:'2026-12-02T00:00:00Z'},
    {id:'user-candidate',title:'反复提及：桂花糯米藕',content:'用户亲手留的候选',keywords:'桂花糯米藕',lifecycle:'candidate',createdBy:'user',createdAt:'2026-12-03T00:00:00Z',updatedAt:'2026-12-03T00:00:00Z'},
    {id:'uncertain-active',title:'反复提及：去花园论坛',content:'他每周去花园论坛看帖，还在里面发过两次帖子，回来会跟助手分享。',keywords:'去花园论坛,反复提及',lifecycle:'active',createdBy:'system',createdAt:'2026-12-04T00:00:00Z',updatedAt:'2026-12-04T00:00:00Z'},
    {id:'garden-fragment',title:'反复提及：去花园论',content:'去花园论',keywords:'去花园论',lifecycle:'active',createdBy:'model',createdAt:'2026-12-15T00:00:00Z',updatedAt:'2026-12-15T00:00:00Z'},
  ])
  const before=(await memoryTransaction(person)).length
  const result=await applyRepeatedMentionWeights(person,convs)
  assert.equal(result.created,0)
  assert.equal(result.rejected,3,'候选+已生效纯碎片（含 createdBy 非 system 的截图同款）都清')
  assert.ok(result.weighted>=1)
  const rows=await memoryTransaction(person)
  assert.equal(rows.length,before,'不生成新记录')
  const real=rows.find(row=>row.id==='real')
  assert.ok(real.repeatWeight>0&&real.repeatMentions>=3,JSON.stringify(real))
  assert.equal(real.updatedAt,'2026-01-06T00:00:00Z','加权不刷更新时间')
  const junk=rows.find(row=>row.id==='junk-candidate')
  assert.equal(junk.lifecycle,'rejected')
  assert.ok(!String(junk.keywords).includes('反复提及'),'墓碑不带标签')
  const active=rows.find(row=>row.id==='junk-active')
  assert.equal(active.lifecycle,'rejected','已生效纯碎片清掉')
  assert.ok(!String(active.keywords).includes('反复提及'),'墓碑不带标签')
  assert.equal(rows.find(row=>row.id==='garden-fragment').lifecycle,'rejected','截图同款碎片清掉')
  const uncertain=rows.find(row=>row.id==='uncertain-active')
  assert.equal(uncertain.lifecycle,'active','正文实质内容拿不准，保留不误删')
  assert.ok(!String(uncertain.keywords).includes('反复提及'),'保留的只剥标签')
  assert.equal(rows.find(row=>row.id==='user-candidate').lifecycle,'candidate','非系统候选不动')
  assert.equal(rows.find(row=>row.id==='real').lifecycle,'active','正式记忆不动')
  assert.deepEqual((await listRepeatedMentionActiveLegacy(person)).map(row=>row.id),['uncertain-active'],'只剩拿不准的可列')
  assert.deepEqual(await listRepeatedMentionCandidates(person),[])
  assert.equal(formatRepeatedMentionPush([{id:'x'}]),'')
  // 幂等：再跑清理/加权无新拒绝、不重复写权重
  const again=await cleanupRepeatedMentions(person)
  assert.equal(again.rejected,0)
  assert.equal((await applyRepeatedMentionWeights(person,convs)).weighted,0)
})

test('旧判断入口只墓碑拒绝，绝不转生效',async()=>{
  const person='repeated-decide'
  await seed(person,[{id:'c1',title:'反复提及：嘻嘻嘻嘻',content:'嘻嘻嘻嘻',keywords:'嘻嘻嘻嘻,反复提及',
    lifecycle:'candidate',createdBy:'system',createdAt:'2026-12-01T00:00:00Z',updatedAt:'2026-12-01T00:00:00Z'}])
  assert.equal((await decideRepeatedMentionCandidate(person,'c1',true)).status,'rejected')
  assert.equal((await memoryTransaction(person))[0].lifecycle,'rejected')
})

test('召回权重只在已相关时加分，无关不顶上来',()=>{
  const base={title:'桂花糯米藕',content:'外婆做的桂花糯米藕',keywords:'桂花糯米藕',lifecycle:'active',person:'p'}
  const plain={...base,id:'a-plain'}
  const weighted={...base,id:'b-weighted',repeatWeight:0.6,repeatMentions:7}
  const {hits}=selectMemoryRecall([plain,weighted],'桂花糯米藕怎么做',{assistantId:'p'})
  assert.equal(hits[0].record.id,'b-weighted')
  assert.deepEqual(selectMemoryRecall([weighted],'火星基地在哪',{assistantId:'p'}).hits,[])
})
