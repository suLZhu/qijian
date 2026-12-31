import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { exportMcpBackup } from '../src/server/mcpBackup.mjs'

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')

test('复扫P1：deny 后提示词纠正、capabilities lookup 真值', () => {
  assert.match(app, /用户已禁止这些工具，本轮用不了/)
  assert.match(app, /lookupAvailable:submittedTools\.has\(TOOL_LOOKUP\)&&!deniedNames\.has\('qijian_tool_lookup'\)/) // 真提交且未被 deny 才宣称 lookup 可用
  assert.match(app, /tools\.some\(t=>t\.function\.name==='study_room'\)/)
})

test('复扫P1：服务器 MCP 备份不带凭据', () => {
  const db = { prepare: () => ({ all: () => [{ id: 'x', name: 's', url: 'https://e.com', transport: 'httpStream', enabled: 1, updated_at: '' }] }) }
  // bindings 查询第二次 prepare 返回空
  let n = 0
  db.prepare = () => ({ all: () => (++n === 1 ? [{ id: 'x', name: 's', url: 'https://e.com', transport: 'httpStream', enabled: 1, updated_at: '' }] : []) })
  const out = exportMcpBackup(db, () => ({ token: 'SECRET', headers: { Authorization: 'Bearer SECRET' } }))
  assert.equal(JSON.stringify(out).includes('SECRET'), false)
  assert.deepEqual(out.services[0].credentials, { token: '', headers: {} })
})
