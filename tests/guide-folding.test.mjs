import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { splitGuideSections } from '../src/guideSections.mjs'

const read = p => readFileSync(new URL('../' + p, import.meta.url), 'utf8')

test('说明分节：真实说明书按 ## 切章，导语去掉一级标题', () => {
  const guide = splitGuideSections(read('docs/USER_GUIDE.md'))
  assert.ok(guide.intro.includes('快速开始'))
  assert.ok(!guide.intro.startsWith('#'))
  assert.ok(guide.sections.length >= 10)
  assert.equal(guide.sections[0].title, '6.31-test 验收速查')
  assert.ok(guide.sections.some(section => section.title.startsWith('8. 查用量、备份和搬家')))
  assert.ok(guide.sections.every(section => section.body.length > 0))
  const small = splitGuideSections('# 标题\n\n导语\n\n## 一\n\n正文一\n\n## 二\n\n正文二\n')
  assert.deepEqual(small, {
    intro: '导语',
    sections: [{ title: '一', body: '正文一' }, { title: '二', body: '正文二' }],
  })
})

test('说明页结构：当前版本无箭头、应用更新/栖间说明折叠、章节折叠行', () => {
  const app = read('src/App.tsx')
  const versionLine = app.split('\n').find(line => line.includes('qj-about-version'))
  assert.ok(versionLine && !versionLine.includes('IconChevronRight'), '当前版本行不应有 ›')
  assert.match(app, /<summary><b className=\"qj-disclosure-label\">应用更新<\/b><QjChevron\/>/)
  assert.match(app, /<summary><b className=\"qj-disclosure-label\">栖间说明<\/b><QjChevron\/>/)
  assert.match(app, /guide-section/)
  assert.match(app, /splitGuideSections\(GUIDE_MARKDOWN\)/)
  const css = read('src/AppLayoutLayers.css')
  assert.match(css, /\.qj-settings-disclosure>summary\{padding:var\(--space-1\) var\(--space-2\)\}/)
})

test('备份页结构：分类表格点格恢复、占用与上限、旧快照入口保留', () => {
  const center = read('src/BackupCenter.tsx')
  assert.match(center, /backup-table/)
  assert.match(center, /aria-label="分类备份表"/)
  assert.match(center, /restoreBundle\(entry, c\.id\)/)
  assert.match(center, /restoreBundle\(entry, ''\)/)
  assert.match(center, /RETENTION\.maxTotalBytes/)
  assert.match(center, /本机备份/)
  assert.match(center, /parseBundle/)
  const app = read('src/App.tsx')
  assert.match(app, /runBackupPlan/)
  assert.ok(!app.includes('runAutoSnapshot'), '启动调度应换新备份机制')
})
