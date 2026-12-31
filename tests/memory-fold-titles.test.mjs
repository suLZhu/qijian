import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8')

test('38 记忆面板折叠标题不重复，旧维护块全退役',()=>{
  const panel=read('MemoryPanel.tsx')
  assert.doesNotMatch(panel,/MemoryConfigFold label="自动整理"/)
  assert.doesNotMatch(panel,/<b>自动整理<\/b>/)
  const dream=read('DreamPanel.tsx')
  assert.doesNotMatch(dream,/<h4>[^<]*(画像与相处|夜梦回响)/)
  assert.doesNotMatch(panel,/画像与相处|固定存储目录|中期摘要|记忆规则说明书/)
})
