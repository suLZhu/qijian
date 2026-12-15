import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {
  DEFAULT_WINDOW_TOKEN_THRESHOLD,estimateWindowTokens,formatWindowTokens,
  normalizeWindowTokenThreshold,readWindowTokenThreshold,windowTokenState,
} from '../src/windowTokens.mjs'

test('本窗 token 估算：中英文、附件文本与图片',()=>{
  assert.equal(estimateWindowTokens([{content:'abcd'}]),1)
  assert.equal(estimateWindowTokens([{content:'你好世界'}]),3)
  assert.equal(estimateWindowTokens([
    {content:'你好',attachments:[{type:'image/png'},{type:'text/plain',textContent:'abcd'}]},
  ]),2+800+1)
  assert.equal(estimateWindowTokens([]),0)
  assert.equal(estimateWindowTokens(undefined),0)
})

test('阈值状态：未到、到阈值提醒、稍后后涨够再提醒、关闭不提醒',()=>{
  assert.equal(windowTokenState(59999,60000).remind,false)
  assert.equal(windowTokenState(60000,60000).remind,true)
  assert.equal(windowTokenState(65000,60000,60000).remind,false)
  assert.equal(windowTokenState(70000,60000,60000).remind,true)
  assert.equal(windowTokenState(999999,0).remind,false)
  assert.equal(normalizeWindowTokenThreshold('12345'),DEFAULT_WINDOW_TOKEN_THRESHOLD)
  assert.equal(normalizeWindowTokenThreshold('0'),0)
  assert.equal(readWindowTokenThreshold({getItem:()=>null}),DEFAULT_WINDOW_TOKEN_THRESHOLD)
  assert.equal(readWindowTokenThreshold({getItem:()=>"0"}),0)
  assert.equal(formatWindowTokens(999),'999')
  assert.equal(formatWindowTokens(12345),'12.3k')
  assert.equal(formatWindowTokens(200000),'200k')
})

test('聊天窗接线：token 细条、阈值选项、归档并开新窗原子动作',async()=>{
  const [layout,app,bar]=await Promise.all([
    readFile(new URL('../src/AppLayout.tsx',import.meta.url),'utf8'),
    readFile(new URL('../src/App.tsx',import.meta.url),'utf8'),
    readFile(new URL('../src/WindowTokenBar.tsx',import.meta.url),'utf8'),
  ])
  assert.match(layout,/WindowTokenBar/)
  assert.match(layout,/onArchiveAndStartNew/)
  assert.match(bar,/本窗约/)
  assert.match(bar,/归档并开新窗/)
  assert.match(bar,/关闭提醒/)
  assert.match(app,/drawerArchiveAndStartNew/)
  assert.match(app,/archived:true/)
})
