import test from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeRouteState, activeLogicalId, fixedRouteId, selectLogicalModel,
  setFixedRoute,
} from '../src/routeState.mjs'

const empty = () => normalizeRouteState(null)

test('线路状态：兼容空数据与只有线路数组的旧结构', () => {
  assert.deepEqual(empty(), { routes: [], active: {}, fixed: {}, aggregates:[],aggregate:{},direct:{} })
  const legacy = normalizeRouteState([{ id: 'r1', logicalId: 'gpt-4o', baseUrl: 'https://a.example.com/v1' }])
  assert.equal(legacy.routes.length, 1)
  assert.equal(legacy.routes[0].logicalId, 'gpt-4o')
  assert.deepEqual(legacy.active, {})
})

test('选中逻辑模型：换模型会解除旧的手动固定', () => {
  let s = setFixedRoute(selectLogicalModel(empty(), 'ming', 'gemini-2.5-pro'), 'ming', 'r1')
  assert.equal(activeLogicalId(s, 'ming'), 'gemini-2.5-pro')
  assert.equal(fixedRouteId(s, 'ming'), 'r1')
  s = selectLogicalModel(s, 'ming', 'gpt-4o')
  assert.equal(activeLogicalId(s, 'ming'), 'gpt-4o')
  assert.equal(fixedRouteId(s, 'ming'), '', '固定不能串到另一个模型上')
  assert.equal(activeLogicalId(s, 'other', 'fallback-model'), 'fallback-model')
})

