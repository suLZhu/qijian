import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {normalizeThemePack,applyPackVars} from '../src/themePack.mjs'

function stubDocument(){
  const vars=new Map()
  globalThis.document={
    documentElement:{style:{setProperty:(k,v)=>vars.set(k,v),removeProperty:k=>vars.delete(k)},
      toggleAttribute(){}},
    body:{classList:{toggle(){},remove(){},add(){}}},
    head:{appendChild(){}},
    createElement:()=>({}),
    getElementById:()=>null,
  }
  return vars
}

test('Base/Skin：包几何变量锁回骨架，颜色与气泡放行，skin 槽桥接',()=>{
  const vars=stubDocument()
  const pack=normalizeThemePack({format:'qijian-theme-pack',name:'几何包',tokens:{
    accent:'#5b8fb9',surface:'#f4f8fb',ink:'#33414d',pageBg:'#eaf4fb',line:'#dbe6ee',muted:'#667788',
    '--radius-card':'18px','--radius-control':'12px','--ui-row-height':'76px','--space-4':'24px',
    '--pill-height':'64px','--border-width':'3px',
  },controls:{radius:20},bubble:{style:'soft',radius:18}})
  applyPackVars(pack,{'--radius':'16px','--radius-lg':'20px','--page-bg':'#fff','--surface':'#fff','--ink':'#111','--accent':'#111','--line':'#ddd','--divider':'#eee','--muted':'#666','--field':'#f5f5f5','--accent-contrast':'#fff','--ok':'#2f7d4a','--danger':'#c24136','--surface-elevated':'#fff'})
  // 几何锁骨架
  assert.equal(vars.get('--radius'),'2px')
  assert.equal(vars.get('--radius-lg'),'4px')
  assert.equal(vars.get('--radius-card'),'2px')
  assert.equal(vars.get('--radius-control'),'2px')
  assert.equal(vars.get('--theme-control-radius'),'2px')
  assert.equal(vars.get('--space-4'),'16px')
  assert.equal(vars.get('--qj-pill-height'),'32px')
  assert.equal(vars.get('--border-width'),'1px')
  assert.equal(vars.has('--ui-row-height'),false)
  // 颜色放行
  assert.equal(vars.get('--accent'),'#5b8fb9')
  assert.equal(vars.get('--surface'),'#f4f8fb')
  // skin 桥接
  assert.equal(vars.get('--skin-canvas-bg'),'var(--page-bg)')
  assert.equal(vars.get('--skin-bg-surface'),'var(--surface)')
  assert.equal(vars.get('--skin-accent'),'var(--accent)')
  assert.equal(vars.get('--skin-line-color'),'var(--line)')
})

test('骨架常驻类：16格/顶栏/行高挂 qj-base，素胚专属仍挂 plain-base',()=>{
  const css=readFileSync('src/base-layout.css','utf8')
  assert.match(css,/body\.qj-base \.qj-preview \.qj-settings-grid/)
  assert.match(css,/body\.qj-base \.qj-preview \.qj-topbar\{/)
  assert.match(css,/body\.qj-base \.qj-mood-card\{/)
  assert.doesNotMatch(css,/body\.plain-base \.qj-preview \.qj-settings-grid/)
  const app=readFileSync('src/App.tsx','utf8')
  assert.match(app,/classList\.add\('qj-base'\)/)
  assert.doesNotMatch(app,/mist\.css|minimal\.css/)
})
