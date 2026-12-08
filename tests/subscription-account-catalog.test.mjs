import test from 'node:test'
import assert from 'node:assert/strict'
import {accountVendorId,applyAccountCatalog,reconcileAccountCatalog,removeAccountCatalog,subscriptionToken,matchGrokLogin,mergeGrokAccounts,applyMergedAccountCatalog} from '../src/subscriptionAccountCatalog.mjs'
import {normalizeSubscriptions} from '../src/subscriptionChannels.mjs'
import {routeRequestParams} from '../src/modelRoutes.mjs'
import {resolveChatAccess,syncVendorProfiles} from '../src/vendors.mjs'

const accounts=normalizeSubscriptions([
  {id:'one',channelId:'gpt',label:'号一',vendorKeyId:'ka',availableModels:['shared','only-a'],pickedModels:['shared'],accountId:'a',loggedIn:true},
  {id:'two',channelId:'gpt',label:'号二',vendorKeyId:'kb',availableModels:['shared','only-b'],pickedModels:['only-b'],accountId:'b',loggedIn:true},
]).map(a=>({...a,vendorId:accountVendorId(a)}))
test('same-channel accounts retain separate tokens, model pools and upstream account IDs',()=>{
  const [a,b]=accounts
  let vendors=applyAccountCatalog([],a,'token-a')
  vendors=applyAccountCatalog(vendors,b,'token-b')
  assert.equal(subscriptionToken(a,vendors),'token-a')
  assert.equal(subscriptionToken(b,vendors),'token-b')
  assert.deepEqual(resolveChatAccess(vendors,accounts,b.vendorId,'',''),{apiKeys:['token-b'],protocol:'codex',accountId:'b'})
  const previouslyB=vendors[1]
  const nextA={...a,pickedModels:['only-a']}
  vendors=applyAccountCatalog(vendors,nextA)
  assert.equal(vendors[1],previouslyB)
  assert.deepEqual(syncVendorProfiles(vendors,[]).map(p=>p.model),['only-a','only-b'])
  assert.deepEqual(removeAccountCatalog(vendors,nextA,[b]),[previouslyB])
})

test('sync never resurrects deliberately unchecked candidates',()=>{
  const a={...accounts[0],modelSource:'candidate',pickedModels:[],availableModels:['candidate-old']}
  assert.deepEqual(reconcileAccountCatalog(a,['actual']),{availableModels:['actual'],pickedModels:[],modelCount:0,modelSource:'account'})
  assert.deepEqual(reconcileAccountCatalog(a,[]),{availableModels:['candidate-old'],pickedModels:[],modelCount:0,modelSource:'candidate'})
})
test('old OpenAI vendor preserves unrelated manual key, naming and overrides',()=>{
  const a={...accounts[0],vendorId:'openai',availableModels:['shared','manual']}
  const model={id:'manual',name:'手填显示名',selected:true,hidden:true}
  const old={id:'openai',builtin:true,keys:[{id:'manual-key',value:'fixture'}],models:[model],modelOverrides:{manual:{displayName:'别名'}}}
  const [next]=applyAccountCatalog([old],a,'token-a')
  assert.equal(next.modelOverrides,old.modelOverrides)
  assert.deepEqual(next.models.map(m=>m.id),['shared','manual'])
  const [cleared]=removeAccountCatalog([next],a,[])
  assert.deepEqual(cleared.keys,old.keys)
  assert.deepEqual(cleared.models,[model])
})

const grokRows=normalizeSubscriptions([
  {id:'old',channelId:'grok',vendorId:'sub-xai',vendorKeyId:'ko',loggedIn:true,availableModels:['grok-old'],pickedModels:['grok-old']},
  {id:'fresh',channelId:'grok',vendorId:'fresh-xai',vendorKeyId:'kf',loggedIn:true,identity:'person@test.invalid',lastAuthAttempt:'attempt-f',availableModels:['grok-new'],refreshToken:'fresh-refresh'},
])
const grokVendors=grokRows.reduce((all,a,i)=>applyAccountCatalog(all,a,i?'fresh-token':'old-token'),[])
test('Grok reauthorization reuses a uniquely matching account, never an unnamed account by default',()=>{
  assert.equal(matchGrokLogin(grokRows,' PERSON@test.invalid ','another-attempt')?.id,'fresh')
  assert.equal(matchGrokLogin(grokRows,'','attempt-f')?.id,'fresh')
  assert.equal(matchGrokLogin(grokRows,'different@test.invalid','attempt-f'),undefined)
  assert.equal(matchGrokLogin(grokRows,'','new-attempt'),undefined)
  assert.equal(matchGrokLogin([...grokRows,{...grokRows[1],id:'duplicate'}],'person@test.invalid','new-attempt'),undefined)
})
test('confirmed Grok repair keeps the active credential, old model binding and aggregate route, including after reload and renewal',()=>{
  const merged=mergeGrokAccounts(grokVendors,grokRows,'fresh','old')
  const rows=normalizeSubscriptions(JSON.parse(JSON.stringify(merged.subscriptions)))
  const [alias,owner]=rows
  assert.equal(rows.filter(a=>!a.mergedInto).length,1)
  assert.equal(alias.mergedInto,'fresh')
  assert.equal(owner.refreshToken,'fresh-refresh')
  assert.deepEqual(owner.pickedModels,['grok-old'])
  assert.deepEqual(syncVendorProfiles(merged.vendors,[]).map(p=>p.id),['vendor:sub-xai:grok-old'])
  const rotated=applyMergedAccountCatalog(merged.vendors,rows,owner,'rotated-token')
  assert.deepEqual(resolveChatAccess(rotated,rows,'sub-xai','ko','').apiKeys,['rotated-token'])
  const route=routeRequestParams({id:'r',vendorId:'fresh-xai',keyId:'kf',model:'grok-new'},rotated,[],rows)
  assert.deepEqual([route.subscriptionProtocol,route.apiKeys],['grok',['rotated-token']])
  const cleared=applyMergedAccountCatalog(rotated,rows,{...owner,pickedModels:[]})
  assert.deepEqual(syncVendorProfiles(cleared,[]),[])
  assert.equal(mergeGrokAccounts(grokVendors,[{...grokRows[0],identity:'other@test.invalid'},grokRows[1]],'fresh','old'),undefined)
})
