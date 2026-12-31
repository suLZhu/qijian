import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { packFromZip, normalizeThemePack, sanitizePackCss, themePackArt } from '../src/themePack.mjs'

const root = new URL('../', import.meta.url)
const read = path => readFileSync(new URL(path, root), 'utf8')
const packDir = mkdtempSync(join(tmpdir(), 'qijian-theme-packs-'))
execFileSync('node', ['scripts/build-theme-packs.mjs', packDir], { stdio: 'ignore' })

test('主包只留花笺：四套资产/CSS/loader 不在 src', () => {
  for (const gone of [
    'src/assets/crayon-scrapbook.zip', 'src/assets/rain-radio.zip',
    'src/PigClawSkin.css', 'src/RainRadio.css',
    'src/builtinCrayon.ts', 'src/builtinPigClaw.ts', 'src/assets/sunny-sky', 'src/NightWhiteSkin.css', 'src/builtinNightWhite.ts', 'src/assets/night-white-memory.svg',
  ]) assert.equal(existsSync(new URL(gone, root)), false, gone)
  const frames = readdirSync(new URL('src/assets/avatar-frames', root))
  assert.ok(frames.every(f => f.startsWith('flower-')), frames.join())
  const grid = readdirSync(new URL('src/assets/settings-grid', root))
  assert.ok(grid.every(f => f.startsWith('flower-')), grid.join())
  const assets = readdirSync(new URL('src/assets', root))
  assert.ok(!assets.some(f => f.startsWith('pig-claw-')), assets.join())
  // 注册表只有元数据，没有资产 loader
  const registry = read('src/builtinThemes.ts')
  assert.doesNotMatch(registry, /loadBuiltInCrayon|loadBuiltInPigClaw|loadRadio|\.zip\?url/)
  assert.doesNotMatch(registry, /loadBuiltInNightWhite|BUILTIN_THEME_PACKS/)
})

test('共用机制留主包：16格绘制、统一四季场景、夜白/噗叽共享主页规则', () => {
  const grid = read('src/SettingsGridSkins.css')
  assert.match(grid, /--skin-settings-axis/)
  assert.match(grid, /data-default-flower/)
  assert.match(grid, /data-home-scene-theme=night-white/)
  // 回廊不再接受主题包场景图片，统一四季道路，旧导入包仍可作为普通主题保存。
  assert.match(read('src/MemoryCorridor.tsx'), /<MemoryRoadArt/)
  assert.doesNotMatch(read('src/MemoryCorridor.tsx'), /memory-scene-plush|memory-scene-original|sceneImage/)
  // 夜白与噗叽共用的主页窗卡规则留主包，导入噗叽后仍生效
  assert.match(read('src/HomeThemeScenes.css'),
    /:is\(\[data-home-layout=night-white\],\[data-home-layout=pig-claw\]\) \.qj-window-info/)
  // 花笺/夜白资产在主包
  for (const kept of [
    'src/assets/flower-notes/paper-song.woff',
    'src/assets/memory-scroll-kai.woff2', 'src/assets/window-flowers.webp',
  ]) assert.ok(existsSync(new URL(kept, root)), kept)
})

test('四套主题包可导入且完整：css/头像框/图标/字体/布局齐全', async () => {
  const expected = [
    ['栖间主题-夜白.zip', 'qijian-night-white', 'night-white', false, 0],
    ['栖间主题-我的蜡笔本.zip', 'qijian-crayon-childbook', 'scrapbook', true, 76],
    ['栖间主题-噗叽抓娃娃.zip', 'qijian-pig-claw', 'pig-claw', false, 0],
    ['栖间主题-晴空电台.zip', 'qijian-rain-radio', 'radio', true, 84],
  ]
  for (const [file, id, layout, hasFont, iconCount] of expected) {
    const pack = await packFromZip(readFileSync(join(packDir, file)))
    assert.equal(pack.id, id, file)
    assert.equal(pack.tokens['--home-layout'], layout, file)
    assert.ok(pack.css && pack.css.length > 5000, file + ' css')
    assert.doesNotMatch(pack.css, /url\(['"]?assets\//, file + ' css 相对引用未解析')
    assert.match(pack.css, /data:image/, file + ' css 装饰图')
    assert.equal(Object.keys(pack.avatarFrames || {}).length, 6, file + ' 头像框')
    for (const frame of Object.values(pack.avatarFrames)) assert.match(frame, /^data:image\/svg\+xml/)
    assert.equal(Object.keys(pack.icons || {}).length, iconCount, file + ' 图标')
    assert.equal(!!pack.font?.src, hasFont, file + ' 字体')
    // 存进 localStorage 再读回（loadThemePacks 的 normalize）不丢 css/框
    const again = normalizeThemePack(JSON.parse(JSON.stringify(pack)))
    assert.equal(again.css, pack.css, file + ' css 往返')
    assert.deepEqual(again.avatarFrames, pack.avatarFrames, file + ' 头像框往返')
  }
  const pig = await packFromZip(readFileSync(join(packDir, '栖间主题-噗叽抓娃娃.zip')))
  assert.match(themePackArt(pig, 'claw-doll-image'), /^data:image\/webp/)
  assert.match(themePackArt(pig, 'claw-bonus-image'), /^data:image\/webp/)
  assert.match(themePackArt(pig, 'memory-scene-image'), /^data:image\/svg\+xml/)
  assert.match(pig.css, /\.qj-claw-cabinet/)
  assert.match(pig.css, /\[data-home-scene-theme=pig-claw\] \.memory-scene-plush\{display:block\}/)
})

test('旧版四套包（无 css）被识别为待重新导入，不静默', async () => {
  const { legacyExportedPack } = await import('../src/builtinThemes.ts').catch(() => ({}))
  // builtinThemes.ts 是 TS，node 直读不了时退回源码断言
  if (!legacyExportedPack) {
    const registry = read('src/builtinThemes.ts')
    assert.match(registry, /legacyExportedPack/)
    assert.match(read('src/App.tsx'), /已改成独立主题包/)
    // 32：占位入口去掉，旧版已导入包在列表里标明待重新导入
    assert.match(read('src/ThemeSettings.tsx'), /旧版 · 皮肤不完整/)
    assert.doesNotMatch(read('src/ThemeSettings.tsx'), /EXPORTED_THEME_PACKS\.filter/)
    return
  }
  assert.equal(legacyExportedPack({ id: 'qijian-pig-claw' }), true)
  assert.equal(legacyExportedPack({ id: 'qijian-pig-claw', css: '.a{}' }), false)
  assert.equal(legacyExportedPack({ id: 'custom' }), false)
})

test('包 CSS 净化：剥 @import/脚本式构造，超限拒绝', () => {
  const cleaned = sanitizePackCss(
    '@import url("https://evil.example/x.css"); .a{color:red;behavior:url(x.htc)} .b{width:expression(alert(1))}')
  assert.doesNotMatch(cleaned, /@import|behavior|expression\(/)
  assert.match(cleaned, /\.a\{color:red/)
  assert.throws(() => sanitizePackCss('x'.repeat(600 * 1024)), /CSS 太大/)
})
