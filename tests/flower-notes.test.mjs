import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import ts from 'typescript'

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const load=async path=>import('data:text/javascript;base64,'+Buffer.from(
  ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ESNext}}).outputText
).toString('base64'))
const { defaultFlower }=await load('src/layout/flowerNotes.ts')
const { settingsGridItems, aggregateSettingTabs }=await load('src/layout/sections.ts')

test('花笺覆盖默认页面，设置每个内页挑选稳定的小图案',()=>{
  const ids=['home','phone','chat','theme','album','phone-call','phone-mood','profile'].map(view=>defaultFlower(view,null,true,false,'stars'))
  ids.push(defaultFlower('memory-space',null,true,false,'stars'),defaultFlower('memory-space',null,true,false,'dream'))
  ids.push(defaultFlower('settings',null,true,false,'stars'))
  const settings=[]
  for(const section of settingsGridItems){
    for(const tab of aggregateSettingTabs[section]??[section]){
      const motif=defaultFlower('settings',section,true,false,'stars',tab)
      assert.equal(defaultFlower('settings',section,false,false,'stars',tab),motif)
      settings.push(motif)
    }
  }
  const art=new Set(['peony','willow','sleeping-cat','butterfly'])
  assert.deepEqual(new Set(settings),art)
  assert.ok([...ids,...settings].every(id=>art.has(id)))
  assert.ok(existsSync(new URL('../src/assets/flower-notes/soft-impressions.webp',import.meta.url)))
  assert.equal(defaultFlower('circle',null,true,false,'stars'),'lily-of-the-valley')
  assert.ok(existsSync(new URL('../src/assets/flower-notes/circle-lily-paper.webp',import.meta.url)))
  assert.match(read('src/FlowerNotes.css'), /border-image-slice:[^;]+fill/)
  for(const id of art)assert.ok(read('src/FlowerNotes.css').includes('[data-default-flower='+id+']'),id)
  assert.notEqual(defaultFlower('settings','外观与主题',true,false,'stars','全局主题'),defaultFlower('settings','外观与主题',true,false,'stars','助手主题'))
})
test('助手主题和显式壁纸优先；默认小手机独立组件有背景压纹',()=>{
  for(const view of ['chat','phone','phone-call','phone-mood','memory-space','album','profile'])assert.equal(defaultFlower(view,null,false,false,'stars'),undefined)
  assert.equal(defaultFlower('phone',null,true,true,'stars'),'sleeping-cat')
  assert.equal(defaultFlower('phone',null,false,true,'stars'),undefined)
})
