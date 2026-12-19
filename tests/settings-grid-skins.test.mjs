import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/SettingsGridSkins.css', 'utf8')
const app = readFileSync('src/App.tsx', 'utf8')

test('16格五套破格皮肤：作用域限设置首页、装饰不拦点击、无内联svg', () => {
  assert.ok(app.includes("import './SettingsGridSkins.css'"))
  for (const sel of ['data-default-flower', 'data-home-scene-theme=night-white',
    'data-home-scene-theme=pig-claw', 'data-scrapbook', 'data-radio'])
    assert.ok(css.includes(sel), sel)
  // 每条规则都限定在设置首页作用域，不污染其他页面/主题
  for (const line of css.split('\n')) {
    if (line.includes('.qj-settings-') && line.includes('{'))
      assert.ok(line.includes('data-settings-surface=index'), line)
  }
  assert.ok(css.includes('pointer-events:none'))
  assert.ok(!css.includes('<svg'), '装饰只能走 background-image data URI')
  assert.ok(css.includes('data:image/svg+xml'))
  // 骨架几何不被皮肤改动：不写格子尺寸/顺序相关属性
  assert.ok(!/\.qj-settings-cell\{[^}]*\b(block-size|min-height|grid-template|order)\b/.test(css))
})
