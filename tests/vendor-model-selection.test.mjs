import assert from 'node:assert/strict'
import test from 'node:test'
import { visibleVendorModelIds, summarizeModelSelection, changeModelSelection, applyVendorModelSelection } from '../src/vendorModelSelection.mjs'
import { normalizeVendors, syncVendorProfiles, vendorModelProfileId } from '../src/vendors.mjs'
import { resolveModelConfig } from '../src/resourceBindings.mjs'

const edits = () => new Map()

test('empty set is a no-op and 100 consecutive clicks alternate on a single result', () => {
  const draft = edits(), saved = new Set()
  assert.deepEqual(summarizeModelSelection([], () => true), { selected: 0, total: 0, all: false })
  assert.equal(changeModelSelection(draft, saved, []), draft)
  let next = draft
  for (let i = 0; i < 100; i++) {
    next = changeModelSelection(next, saved, ['one'])
    assert.equal(next.get('one') ?? false, i % 2 === 0)
  }
  assert.equal(next.size, 0)
})

test('partial selection becomes all, then none; search preserves edits outside that scope', () => {
  const rows = [{ id: 'gpt-a', name: 'ＧＰＴ Lite' }, { id: 'manual', name: '手动模型' }]
  const remote = ['gpt-a','gpt-b','claude']
  const ids = visibleVendorModelIds(remote, rows, 'ｇｐｔ')
  assert.deepEqual(ids, ['gpt-a','gpt-b'])
  assert.deepEqual(visibleVendorModelIds(remote, rows, '手动'), ['manual'])
  assert.deepEqual(visibleVendorModelIds(remote, rows, '不存在'), [])
  const saved = new Set(['gpt-a','claude'])
  let draft = changeModelSelection(edits(), saved, ['manual'], true)
  draft = changeModelSelection(draft, saved, ids)
  assert.deepEqual(summarizeModelSelection(ids, id => draft.get(id) ?? saved.has(id)), { selected: 2, total: 2, all: true })
  draft = changeModelSelection(draft, saved, ids)
  assert.deepEqual([...draft], [['manual',true],['gpt-a',false]])
  assert.equal(draft.get('claude') ?? saved.has('claude'), true)
})

test('saving changes only affected rows and available profile pool, without breaking an existing binding', () => {
  const bound = {id:'gpt-4o',name:'原有显示名',source:'existing',hidden:true,selected:true}
  const other = {id:'kept',name:'Keep',selected:true}
  const vendor = {id:'a',name:'甲',endpoint:'https://a.test/v1',models:[bound,other]}
  const supplierB = {id:'b',name:'乙',endpoint:'https://b.test/v1',models:[other]}
  const updates = new Map([['gpt-4o',false],['new',true]])
  const rows = applyVendorModelSelection(vendor.models,updates)
  assert.deepEqual(rows[0], {...bound,selected:false,pausedSelection:true})
  assert.equal(rows[1], other)
  assert.equal(bound.selected, true)
  const restored = normalizeVendors(JSON.parse(JSON.stringify([{...vendor,models:rows},supplierB])))
  assert.equal(restored[0].models.find(row=>row.id===bound.id)?.pausedSelection,true)
  const profiles = syncVendorProfiles(restored,[{id:'manual-profile',model:'manual'}])
  assert.deepEqual(profiles.map(profile=>profile.id),['vendor:a:kept','vendor:a:new','vendor:b:kept','manual-profile'])
  const fallback = {endpoint:'',model:''}
  assert.deepEqual(resolveModelConfig(vendorModelProfileId('a',bound.id),profiles,fallback,restored),
    {endpoint:vendor.endpoint,model:bound.id,vendor:vendor.name,vendorId:vendor.id})
  assert.equal(resolveModelConfig('vendor:b:kept',profiles,fallback,restored).endpoint,supplierB.endpoint)
  assert.equal(resolveModelConfig('vendor:a:missing',profiles,fallback,restored), fallback)
  assert.equal(resolveModelConfig('vendor:a:'+bound.id,profiles,fallback,[{...restored[0],enabled:false},restored[1]]),fallback)
  assert.equal(applyVendorModelSelection(rows,new Map([[bound.id,true]]))[0].pausedSelection,undefined)
})
