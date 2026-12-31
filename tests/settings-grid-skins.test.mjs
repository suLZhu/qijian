import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const css = readFileSync('src/SettingsGridSkins.css', 'utf8')
const app = readFileSync('src/App.tsx', 'utf8')

test('16格五套破格皮肤：作用域限设置首页、装饰不拦点击、无内联svg', () => {
  assert.ok(app.includes("import './SettingsGridSkins.css'"))
  // 226 分解：主包只留花笺/夜白段 + 共用绘制机制；蜡笔/噗叽/晴空段在主题包
  for (const sel of ['data-default-flower', 'data-home-scene-theme=night-white'])
    assert.ok(css.includes(sel), sel)
  for (const [pack, sel] of [['night', 'data-home-scene-theme=night-white'], ['crayon', 'data-scrapbook'], ['pig', 'data-home-scene-theme=pig-claw'], ['radio', 'data-radio']]) {
    const packCss = readFileSync(`theme-packs/${pack}/theme.css`, 'utf8')
    assert.ok(packCss.includes(sel), pack + ' ' + sel)
    assert.ok(!packCss.includes('<svg'), pack + ' 装饰只能走 background-image')
  }
  // 每条规则都限定在设置首页作用域，不污染其他页面/主题
  for (const line of css.split('\n')) {
    if (line.includes('.qj-settings-') && line.includes('{'))
      assert.ok(line.includes('data-settings-surface=index'), line)
  }
  assert.ok(css.includes('pointer-events:none'))
  assert.ok(!css.includes('<svg'), '装饰只能走 background-image data URI')
  assert.match(css, /assets\/settings-grid/)
  // 骨架几何不被皮肤改动：不写格子尺寸/顺序相关属性
  assert.ok(!/\.qj-settings-cell\{[^}]*\b(block-size|min-height|grid-template|order)\b/.test(css))
})

test('装饰留在顶栏与目录的绘制层，不改按钮热区或独立子页', () => {
  assert.match(css, /> \.qj-topbar::after\s*\{[^}]*pointer-events:none/)
  assert.match(css, /\.qj-settings-page\[data-settings-home\]::after\s*\{[^}]*pointer-events:none/)
  assert.match(css, /\.qj-settings-grid::before\s*\{[^}]*pointer-events:none/)
  assert.doesNotMatch(css, /data-settings-surface=detail/)
  assert.doesNotMatch(css, /\.qj-settings-cell(?:\:[\w-]+)?\s*\{[^}]*\b(?:transform|clip-path):/)
  const images = [...new Set([...css.matchAll(/url\(["'](\.\/assets\/settings-grid\/[^"']+\.svg)["']\)/g)].map(m => m[1]))]
  assert.ok(images.length >= 2)
  for (const path of images) {
    const svg = readFileSync('src/'+path.slice(2), 'utf8')
    assert.match(svg, /^<svg[\s\S]+<\/svg>\s*$/)
    assert.doesNotMatch(svg, /<(?:script|image|foreignObject)\b/)
  }
})
