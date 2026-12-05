import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decideTaskConsumption, parseTaskEnvelope, taskResultEnvelope } from '../src/taskResult.mjs'
import { createRollingBackup } from '../src/server/backup.mjs'

test('17 坏信封安全跳过', () => {
  assert.equal(decideTaskConsumption([], 'not json').action, 'skip_invalid')
  assert.equal(decideTaskConsumption([], JSON.stringify({ hello: 'world' })).action, 'skip_invalid')
  assert.equal(decideTaskConsumption([], JSON.stringify({ runId: '' })).action, 'skip_invalid')
  assert.equal(decideTaskConsumption(null, null).action, 'skip_invalid')
  // 正常信封解析
  const env = parseTaskEnvelope(taskResultEnvelope({ runId: 'r1', taskId: 't1', conversationId: 'c1', title: 'T', answer: 'A' }))
  assert.deepEqual(env, { runId: 'r1', taskId: 't1', conversationId: 'c1', title: 'T', prompt: '', answer: 'A' })
})

// ============================================================================
// 18) 备份文件可实际打开读取（第一轮复核项 4）
// ============================================================================
test('18 SQLite 备份文件可打开读取', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-home-backup-'))
  try {
    const dbPath = join(dir, 'ai-home.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE memories (id TEXT PRIMARY KEY, content TEXT NOT NULL)')
    db.prepare('INSERT INTO memories VALUES (?,?)').run('m1', '备份里的记忆')

    const result = createRollingBackup(db, dbPath)
    assert.equal(result.ok, true)
    // 用只读方式打开备份文件，真实读回数据
    const backup = new DatabaseSync(result.target, { readOnly: true })
    const row = backup.prepare('SELECT content FROM memories WHERE id=?').get('m1')
    assert.equal(row.content, '备份里的记忆')
    backup.close()
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ============================================================================
// 19) 备份保留份数与失败行为（第一轮复核项 5）
// ============================================================================
test('19 备份保留份数限制与失败不阻断', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ai-home-backup-keep-'))
  try {
    const dbPath = join(dir, 'ai-home.sqlite')
    const db = new DatabaseSync(dbPath)
    db.exec('CREATE TABLE t (x TEXT)')
    const backupDir = join(dir, 'backups')
    // 预先放置 7 个旧备份（文件名按时间排序，旧的在前）
    mkdirSync(backupDir, { recursive: true })
    for (let i = 1; i <= 7; i++) {
      writeFileSync(join(backupDir, `ai-home-2020-01-0${i}T00-00-00-000Z.sqlite`), 'old')
    }
    const result = createRollingBackup(db, dbPath)
    assert.equal(result.ok, true)
    const files = readdirSync(backupDir).filter(f => /^ai-home-.*\.sqlite$/.test(f))
    assert.equal(files.length, 5, '7 旧 + 1 新 → 收敛到保留上限 5 份（含最新）')
    assert.ok(!files.includes('ai-home-2020-01-01T00-00-00-000Z.sqlite'), '最旧的备份被清理')
    assert.ok(!files.includes('ai-home-2020-01-03T00-00-00-000Z.sqlite'), '超出保留窗口的旧备份被清理')
    assert.ok(files.includes('ai-home-2020-01-04T00-00-00-000Z.sqlite'), '保留窗口内的备份不被误删')

    // 失败行为：备份目录无法创建（父路径是一个文件）→ 返回 ok:false 且不抛错
    const blocker = join(dir, 'blocker')
    writeFileSync(blocker, 'not a dir')
    const failed = createRollingBackup(db, join(blocker, 'nested', 'ai-home.sqlite'))
    assert.equal(failed.ok, false)
    assert.ok(failed.error, '失败带可诊断的错误信息')
    db.close()
  } finally {
    // Windows 下 sqlite 句柄释放可能有延迟，临时目录清理失败不影响断言结论。
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* best-effort */ }
  }
})
