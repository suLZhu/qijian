import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'

const read=path=>readFileSync(new URL('../src/'+path,import.meta.url),'utf8')

test('38 memory maintenance folds do not repeat their title inside',()=>{
  const panel=read('MemoryPanel.tsx')
  // 折叠行标题保留，展开内容不再重复同名标题
  for(const label of ['自动整理','夜梦回响','画像与相处','固定存储目录'])
    assert.match(panel,new RegExp(`MemoryConfigFold label="${label}"`))
  assert.doesNotMatch(panel,/<b>自动整理<\/b>/)
  const dream=read('DreamPanel.tsx')
  assert.doesNotMatch(dream,/<h4>[^<]*(画像与相处|夜梦回响)/)
  // 诊断页无折叠行包裹，标题保留
  assert.match(dream,/diagnostic&&<h4>做梦任务<\/h4>/)
  assert.doesNotMatch(read('FixedMemoryPanel.tsx'),/<h4>固定存储目录<\/h4>/)
})
