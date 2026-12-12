import test from 'node:test'
import assert from 'node:assert/strict'
import { memoryModelOptions } from '../src/memoryModels.mjs'

test('memory model menus show only selected visible models from enabled vendors', () => {
  const vendors = [
    { id: 'ds', name: 'DeepSeek', models: [
      { id: 'flash', name: 'Flash', selected: true },
      { id: 'catalog-only', name: 'Not picked', selected: false },
      { id: 'hidden', name: 'Hidden', selected: true, hidden: true },
    ] },
    { id: 'embed', name: 'Embeddings', usage: 'function', models: [{ id: 'bge', name: 'BGE', selected: true }] },
    { id: 'disabled', name: 'Disabled', enabled: false, models: [{ id: 'picked', selected: true }] },
  ]
  assert.deepEqual(memoryModelOptions(vendors), [
    { vendorId: 'ds', model: 'flash', label: 'DeepSeek · Flash' },
    { vendorId: 'embed', model: 'bge', label: 'Embeddings · BGE' },
  ])
  assert.deepEqual(memoryModelOptions([]), [])
})
