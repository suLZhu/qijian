import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import ts from 'typescript'

const read=path=>readFileSync(new URL('../'+path,import.meta.url),'utf8')
const load=async path=>import('data:text/javascript;base64,'+Buffer.from(
  ts.transpileModule(read(path),{compilerOptions:{module:ts.ModuleKind.ESNext,target:ts.ScriptTarget.ESNext}}).outputText
).toString('base64'))
const { defaultFlower, flowerPlacement, flowerSheet }=await load('src/layout/flowerNotes.ts')
const { settingItems }=await load('src/layout/sections.ts')

test('花笺给一级设置和每个设置入口独立配置花纹，且都有本地资源',()=>{
  const ids=['home','circle','phone','chat','theme','album','phone-call','profile'].map(view=>defaultFlower(view,null,true,false,'stars'))
  ids.push(defaultFlower('memory-space',null,true,false,'stars'),defaultFlower('memory-space',null,true,false,'dream'))
  ids.push(defaultFlower('settings',null,true,false,'stars'),...settingItems.map(([section])=>defaultFlower('settings',section,true,false,'stars')))
  assert.equal(new Set(ids).size,ids.length)
  assert.equal(defaultFlower('settings','外观与主题',true,false,'stars','助手主题'),'appleblossom')
  ids.push('appleblossom')
  assert.deepEqual(new Set(ids.map(flowerPlacement)),new Set(['top','middle','bottom']))
  for(const id of ids){
    assert.ok(existsSync(new URL('../src/assets/flower-notes/relief-'+flowerSheet(id)+'.webp',import.meta.url)),id)
    assert.ok(read('src/FlowerNotes.css').includes('[data-default-flower='+id+']'),id)
  }
})
test('助手主题、显式壁纸和小手机自定义组件不继承默认花纹',()=>{
  for(const view of ['chat','phone','phone-call','memory-space','album','profile'])assert.equal(defaultFlower(view,null,false,false,'stars'),undefined)
  assert.equal(defaultFlower('phone',null,true,true,'stars'),undefined)
})
