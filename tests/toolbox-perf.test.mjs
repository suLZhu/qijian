import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

// 工具箱卡顿回归守卫：点进工具箱第一帧不做重活。
const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('备份页：进页只读目录，表格限行渲染', () => {
  const src = read('src/BackupCenter.tsx')
  const refresh=src.slice(src.indexOf('async function refreshFiles'),src.indexOf('async function inspectBundle'));assert.doesNotMatch(refresh,/readBackupFile\(/)
  assert.match(src, /bundleIndex\.slice\(0, 14\)/)
  // refreshFiles 不再同步循环读全部束文件
  assert.ok(!/for \(const file of list\) \{\s*\n\s*if \(!bundleModeFromName/.test(src))
})

test('诊断页：记录延后读，工具调试展开才渲染', () => {
  const src = read('src/RequestDiagnostics.tsx')
  const refresh=src.slice(src.indexOf('async function refreshFiles'),src.indexOf('async function inspectBundle'));assert.doesNotMatch(refresh,/readBackupFile\(/)
  assert.ok(!src.includes('useState(readDiagnostics)'))
  assert.match(src, /ToolDebugSection/)
})

test('工具页：日志限渲染，轮询无变化不重渲染', () => {
  const src = read('src/ToolDashboard.tsx')
  assert.match(src, /logs\.slice\(0, 50\)/)
  assert.match(src, /logsSignature/)
})

test('说明页：正文展开才渲染，整页懒挂载', () => {
  const src = read('src/App.tsx')
  assert.match(src, /openSections\.has\(section\.title\)/)
  assert.match(src, /guideOpened&&/)
  assert.match(src, /const RequestDiagnostics = lazy/)
})

// CI rerun marker 6.47
// rerun2
// CI rerun marker 6.49
