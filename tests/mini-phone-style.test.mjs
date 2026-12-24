import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

const css=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8')
const src=name=>readFileSync(new URL(`../src/${name}`,import.meta.url),'utf8')

// 207 小手机 UI 精修：顾惟真机规格逐字锁定，防回归成悬浮胶囊/裸飘/分页点。
test('paper index tabs sit upper-right, flush to edge, 224 rounded-left no frame',()=>{
  const phone=css('PhoneSpace.css')
  const tabs=phone.match(/\.mini-space-tabs\{([^}]*)\}/)[1]
  const top=Number(tabs.match(/top:(\d+)%/)[1])
  assert.ok(top>=18&&top<=22,`tab top ${top}% outside 18-22%`)
  assert.match(tabs,/right:0/)
  assert.match(phone,/\.qj-preview \.mini-space-tabs button\.mini-space-tab\{width:13px;height:60px;border:none;border-radius:14px 0 0 14px/)
  assert.match(phone,/button\.mini-space-tab\.is-active\{width:18px;background:var\(--mini-tab-bg[^}]*font-weight:700/)
  assert.doesNotMatch(phone,/button\.mini-space-tab\.is-active::after/)
  assert.doesNotMatch(phone,/mini-space-tab\.is-active \.mini-space-tab-dot\{box-shadow/)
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

test('public calendar and games are plain broken-box cards',()=>{
  const circle=css('CompanionCircle.css')
  assert.match(circle,/\.phone-space \.qj-phone-calendar button\.qj-circle-mini-calendar\{border:none!important;border-radius:2px;background-color:transparent;box-shadow:none!important/)
  assert.doesNotMatch(circle,/\.qj-phone-calendar \.qj-circle-game\{[^}]*justify-self:end/)
})

test('content keeps 24-30px right clearance for the narrower tabs in every space',()=>{
  const phone=css('PhoneSpace.css')
  const canvas=phone.match(/\.mini-space-canvas\{([^}]*)\}/)[1]
  const right=Number(canvas.match(/padding:var\(--space-3\) (\d+)px/)[1])
  assert.ok(right>=24&&right<=30,`canvas right padding ${right}`)
})

test('mini phone page has no bottom pagination dots',()=>{
  const layout=src('AppLayout.tsx')
  assert.match(layout,/const showBottomNav=showMainNav&&view!=='phone'/)
  assert.match(layout,/\{showBottomNav&&\s*<nav className="qj-bottom"/)
  assert.match(layout,/data-main-nav=\{showBottomNav\|\|undefined\}/)
  // 左右滑切主页面保留，回主页不只靠分页点
  assert.match(layout,/const rootSwipe=showMainNav&&/)
})

test('224 tabs are narrower rounded-left, active only longer, dock splits evenly',()=>{
  const phone=css('PhoneSpace.css')
  assert.match(phone,/button\.mini-space-tab\{width:13px;height:60px;[^}]*border-radius:14px 0 0 14px/)
  // 底栏左右对称出血+对称内边距；2026-12-23 修正助手页底栏相册+
  // 糖果柜+书房三项三等分
  assert.match(phone,/\.mini-phone \.phone-launcher-dock\{margin-inline:-12px -28px;padding:8px 12px /)
  assert.match(phone,/\.phone-launcher-dock\{[^}]*grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/)
  const base=css('base-layout.css')
  assert.match(base,/\.mini-space-tabs button\.mini-space-tab\{inline-size:13px!important;block-size:60px!important;[^}]*border:none!important;border-radius:14px 0 0 14px!important\}/)
  assert.match(base,/\.mini-space-tabs button\.mini-space-tab\.is-active\{inline-size:18px!important/)
})

test('2026-12-23 小手机布局：默认公共页、四项公共底栏、书房回助手页、切换全在顶栏',()=>{
  const desktop=src('PhoneDesktop.tsx')
  // 默认进公共页（挂载校正，手动切过不抢）
  assert.match(desktop,/resetToPublic/)
  assert.match(desktop,/manualSpaceRef/)
  // 公共页：网格糖罐/共读/夜梦/游戏屋，最下面纯图标底栏聊天/通话/记忆/中转账本
  assert.match(desktop,/publicAppsList/)
  assert.match(desktop,/publicApps=<>\{publicSugar\}\{publicCoread\}\{publicAppButton\(publicDreamApp\)\}\{publicGames\}<\/>/)
  assert.match(desktop,/publicDock=<nav className="phone-launcher-dock" aria-label="公共页固定应用"/)
  assert.match(desktop,/<RelayBalanceWidget dock assistants=\{assistants\}\/>/)
  assert.doesNotMatch(src('CompanionCircle.tsx'),/小游戏与自主足迹/)
  // 书房是助手的：回助手页底栏（相册+糖果柜+书房），不在公共页
  assert.match(desktop,/const dockApps=\[\['album','相册',IconPhoto\]\]/)
  assert.match(desktop,/aria-label="书房" title="书房"/)
  assert.match(desktop,/onSelect\(\{owner,id:'study',title:'书房',builtin:'study'\}\)/)
  // 页内不双名：共享组件玩家选择、糖罐范围选择都撤掉，切换走顶栏事件
  assert.doesNotMatch(desktop,/选择一起玩的助手/)
  assert.match(desktop,/qijian:phone-switch-space/)
  assert.match(desktop,/qijian:phone-switch-actor/)
  const sugar=src('SugarJar.tsx')
  assert.doesNotMatch(sugar,/qj-sugar-scopes/)
  const layout=src('AppLayout.tsx')
  assert.match(layout,/phoneBuiltinSwitch/)
  assert.match(layout,/sugar-jar/)
  assert.match(layout,/onSwitchInfo=\{setPhoneSwitchInfo\}/)
})
