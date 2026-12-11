import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { initProactive, enabledPersons, configure } from '../src/proactive.mjs'

const PERSON_A = 'assistant-yanweixi'
const PERSON_B = 'assistant-yanshuo'
const OUTSIDE = 'assistant-stranger'

function freshDb() {
  const db = new DatabaseSync(':memory:')
  initProactive(db)
  return db
}

test('enabledPersons 只返回开启自主生活的助手，默认全部关闭', () => {
  const db = freshDb()
  // 初始化只写设置行，默认 enabled=0：未配置不应参与心跳。
  assert.deepEqual(enabledPersons(db), [])
  configure(db, PERSON_A, { enabled: true, mode: 'natural', quiet_start: 23, quiet_end: 8, interval_hours: 12 })
  assert.deepEqual(enabledPersons(db), [PERSON_A])
  configure(db, PERSON_B, { enabled: true, mode: 'lively', quiet_start: 23, quiet_end: 8, interval_hours: 6 })
  assert.deepEqual(enabledPersons(db).sort(), [PERSON_A, PERSON_B].sort())
  // 关闭后立即退出心跳名单。
  configure(db, PERSON_A, { enabled: false, mode: 'natural', quiet_start: 23, quiet_end: 8, interval_hours: 12 })
  assert.deepEqual(enabledPersons(db), [PERSON_B])
})

test('configure 拒绝无效人物，心跳名单不会混入未知 id', () => {
  const db = freshDb()
  assert.throws(() => configure(db, OUTSIDE, { enabled: true, mode: 'natural', quiet_start: 23, quiet_end: 8, interval_hours: 12 }), /无效人物/)
  assert.deepEqual(enabledPersons(db), [])
})
