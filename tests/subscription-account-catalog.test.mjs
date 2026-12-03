import test from 'node:test'
import assert from 'node:assert/strict'
import {accountVendorId,applyAccountCatalog,reconcileAccountCatalog,removeAccountCatalog,subscriptionToken} from '../src/subscriptionAccountCatalog.mjs'
import {normalizeSubscriptions} from '../src/subscriptionChannels.mjs'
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
