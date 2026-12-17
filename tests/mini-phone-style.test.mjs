import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

const css=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8')
const src=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8')

// 207 小手机 UI 精修：顾惟真机规格逐字锁定，防回归成悬浮胶囊/裸飘/分页点。
test('paper index tabs sit upper-right, flush to edge, left corners only',()=>{
  const phone=css('PhoneSpace.css')
  const tabs=phone.match(/\.mini-space-tabs\{([^}]*)\}/)[1]
  const top=Number(tabs.match(/top:(\d+)%/)[1])
  assert.ok(top>=18&&top<=22,`tab top ${top}% outside 18-22%`)
  assert.match(tabs,/right:0/)
  assert.match(tabs,/gap:8px/)
  assert.match(tabs,/align-items:flex-end/)
  assert.match(tabs,/z-index:6/)
  const tab=phone.match(/\.qj-preview \.mini-space-tabs button\.mini-space-tab\{([^}]*)\}/)[1]
  const inactive=Number(tab.match(/width:(\d+)px/)[1])
  assert.ok(inactive>=24&&inactive<=26,`inactive width ${inactive}`)
  assert.match(tab,/border-radius:10px 0 0 10px/)
  assert.match(tab,/border-right:0/)
  assert.match(tab,/margin:0/)
  // 非激活略深略暖纸 + 极浅同色系边框，吸色变量保留
  assert.match(tab,/background:color-mix\(in srgb,var\(--mini-tab-bg,var\(--bg-page,var\(--bg-surface\)\)\) 86%,#b09a7d\)/)
  assert.match(tab,/border:1px solid color-mix\(in srgb,var\(--mini-tab-bg/)
  assert.doesNotMatch(tab,/brightness|inset/)
  const active=phone.match(/button\.mini-space-tab\.is-active\{([^}]*)\}/)[1]
  const activeWidth=Number(active.match(/width:(\d+)px/)[1])
  assert.ok(activeWidth>=30&&activeWidth<=34,`active width ${activeWidth}`)
  assert.match(active,/background:var\(--mini-tab-bg,var\(--bg-page,var\(--bg-surface\)\)\)/)
  assert.match(active,/border-color:transparent/)
  assert.match(active,/box-shadow:-2px 2px 6px rgba\(130,110,90,\.08\)/)
  // 呼吸微光点保留；文件夹打开时签隐藏让浮层在最上
  assert.match(phone,/\.mini-space-dot\{[^}]*animation:mini-space-breathe/)
  assert.match(phone,/\.mini-space-tabs\[data-folder-open\]\{visibility:hidden/)
})

test('quick handle avoids the tab column on the mini phone page only',()=>{
  const layout=src('AppLayout.tsx')
  // 仅小手机页（无打开的应用）且保存位置与签区重叠时临时下移，不写回保存位置
  assert.match(layout,/phoneTabsVisible=view==='phone'&&!phoneApp/)
  assert.match(layout,/shadeAvoidsTabs\?\{'--qj-rail-y':'calc\(20% \+ 232px\)'\}/)
  assert.doesNotMatch(layout,/shadeAvoidsTabs[\s\S]{0,200}localStorage\.setItem\('qijian\.quick-actions\.position'/)
})

test('tabs portal to shell above quick handle, keeping theme vars',()=>{
  const desktop=src('PhoneDesktop.tsx')
  assert.match(desktop,/createPortal\(spaceTabs,tabHost\.host\)/)
  assert.match(desktop,/closest<HTMLElement>\('\.qj-preview'\)/)
  assert.match(desktop,/'--mini-tab-bg' as string\]:row\.themeBgColor/)
  assert.match(desktop,/data-folder-open=\{openFolder&&!selected/)
})

test('public calendar and games are stacked hand-ledger cards',()=>{
  const circle=css('CompanionCircle.css')
  assert.match(circle,/\.qj-phone-calendar\{\s*display:flex;flex-direction:column;gap:12px;/)
  const card=circle.match(/\.phone-space \.qj-phone-calendar button:is\(\.qj-circle-mini-calendar,\.qj-circle-game\)\{([^}]*)\}/)[1]
  // 主题变量派生的半透明卡面，不写死浅色
  assert.match(card,/background:color-mix\(in srgb,var\(--bg-surface\) 85%,transparent\)/)
  assert.match(card,/border:1px solid color-mix\(in srgb,var\(--border-color\) 55%,transparent\)/)
  const radius=Number(card.match(/border-radius:(\d+)px/)[1])
  assert.ok(radius>=14&&radius<=16,`card radius ${radius}`)
  const padding=Number(card.match(/padding:(\d+)px/)[1])
  assert.ok(padding>=14&&padding<=16,`card padding ${padding}`)
  assert.match(card,/box-shadow:0 6px 18px rgba\(130,110,90,\.08\)/)
  // 游戏卡整宽左对齐，文字远离右侧贴纸/把手
  const game=circle.match(/\.qj-phone-calendar \.qj-circle-game\{([^}]*)\}/)[1]
  assert.match(game,/inline-size:100%/)
  assert.match(game,/text-align:start/)
  assert.doesNotMatch(circle,/\.qj-phone-calendar \.qj-circle-game\{[^}]*justify-self:end/)
})

test('content keeps 36-40px right clearance for the tabs in every space',()=>{
  const phone=css('PhoneSpace.css')
  const canvas=phone.match(/\.mini-space-canvas\{([^}]*)\}/)[1]
  const right=Number(canvas.match(/padding:var\(--space-3\) (\d+)px/)[1])
  assert.ok(right>=36&&right<=40,`canvas right padding ${right}`)
})

test('mini phone page has no bottom pagination dots',()=>{
  const layout=src('AppLayout.tsx')
  assert.match(layout,/const showBottomNav=showMainNav&&view!=='phone'/)
  assert.match(layout,/\{showBottomNav&&\s*<nav className="qj-bottom"/)
  assert.match(layout,/data-main-nav=\{showBottomNav\|\|undefined\}/)
  // 左右滑切主页面保留，回主页不只靠分页点
  assert.match(layout,/const rootSwipe=showMainNav&&/)
})
