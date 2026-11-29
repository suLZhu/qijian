import test from 'node:test'
import assert from 'node:assert/strict'
import { assistantStateIds, assistantStateMap } from '../src/assistantState.mjs'

test('加载状态时保留当前助手和列表外已有数据', () => {
  const saved={'assistant-custom':'记忆','assistant-retired':'旧资料'}
  const assistants=[{id:'assistant-default'},{id:'assistant-custom'}]
  const result=assistantStateMap(assistants,saved,()=>'',v=>typeof v==='string')
  assert.deepEqual(result,{'assistant-default':'','assistant-custom':'记忆','assistant-retired':'旧资料'})
  assert.deepEqual(saved,{'assistant-custom':'记忆','assistant-retired':'旧资料'})
})
test('助手状态缺少值时不共用可变数组，并忽略无效来源', () => {
  const data=assistantStateMap(['one','two'],null,()=>[],Array.isArray)
  data.one.push('x')
  assert.deepEqual(data.two,[])
  assert.deepEqual(assistantStateIds(['one'],null,[]),['one'])
})
