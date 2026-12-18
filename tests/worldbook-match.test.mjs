import test from 'node:test'
import assert from 'node:assert/strict'
import { worldEntryMatches } from '../src/worldbookMatch.mjs'
test('常驻条目不受关键词和历史计时参数影响', () => {
  assert.equal(worldEntryMatches({enabled:true,always:true,delay:999,cooldown:999,sticky:4},'你好',[]),true)
  assert.equal(worldEntryMatches({enabled:false,always:true},'你好',[]),false)
})
test('关键词只匹配当前及扫描范围内消息', () => {
  const e={enabled:true,keywords:'雾潮, 灯塔',scanDepth:2}
  assert.equal(worldEntryMatches(e,'你好',[ {role:'user',content:'雾潮'},{role:'user',content:'a'},{role:'user',content:'b'}]),false)
  assert.equal(worldEntryMatches(e,'灯塔',[]),true)
  assert.equal(worldEntryMatches(e,'你好',[ {role:'user',content:'雾潮'},{role:'user',content:'a'}]),true)
  assert.equal(worldEntryMatches({...e,keywords:''},'雾潮',[]),false)
  assert.equal(worldEntryMatches(e,'你好',[{role:'assistant',content:'雾潮来了'}]),false,'助手提到关键词不自触发')
})
test('保留旧条目正则和大小写匹配能力', () => {
  assert.equal(worldEntryMatches({enabled:true,keywords:'abc',caseSensitive:true},'ABC',[]),false)
  assert.equal(worldEntryMatches({enabled:true,keywords:'a.c',useRegex:true},'ABC',[]),true)
  assert.equal(worldEntryMatches({enabled:true,keywords:'[',useRegex:true},'abc',[]),false)
})
