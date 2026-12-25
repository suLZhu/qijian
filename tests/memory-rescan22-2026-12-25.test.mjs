import test from 'node:test'
import assert from 'node:assert/strict'
import * as C from '../src/memoryCore.mjs'

// 原则收口（顾惟定：停逐变体，沾显式私密标记整行升 L3 宁多护不漏护，
// 拆行保留，限制形字段宁多护，形状驱动递归）。正文针中性，不含标记词。
const coll = v => C.collectLegacyMemoryEntries(v,
  { person: 'assistant-a', knownPeople: ['assistant-a'] })
  .entries.map(e => [e.row.text ?? e.row.content, e.row.level || 'L1'])
const harv = v => C.parseLatentHarvest([v]).map(r => [r.text, r.level])
const summ = v => C.summariesFromLegacyMidTerm([v]).map(r => [r.text, r.level || 'L1'])
const noLeak = (name, v, needle = '乙事细节') => {
  for (const [fn, label] of [[coll, 'coll'], [harv, 'harv'], [summ, 'summ']]) {
    const got = fn(v)
    assert.ok(got.length, name + ' ' + label + ' 不整丢')
    assert.ok(!got.some(r => r[1] === 'L1' && (r[0] || '').includes(needle)),
      name + ' ' + label + ' ' + JSON.stringify(got))
  }
  assert.equal(C.normalizeMemoryState(
    { records: [{ id: 'r1', text: v, level: 'L1' }] }).records[0].level,
    'L3', name + ' normalize')
  assert.equal(C.appendRecord(C.blankMemoryState(), { text: v }).record.level,
    'L3', name + ' append')
}

test('收口1 标记集单源 hint 同步：亲密/成人向中性针', () => {
  for (const m of ['亲密：', '亲密记录：', '成人向：', '[亲密]', '【成人向】',
    '太私密：', '这件事很私密：', '仅本人：', '仅自己：', '只给自己看：',
    '保密：', '绝密：', '敏感：', '私人：', '不公开：', '限制级：',
    'private:', 'intimate:', 'confidential:'])
    noLeak('bare ' + m, '普通甲事\n- ' + m + ' 乙事细节')
})

test('收口2 显式标记任意位置整行 L3，拆行保留', () => {
  for (const v of ['乙事细节 [私密]', '乙事细节（私密）', '乙事细节 #私密',
    '乙事细节【L3】'])
    noLeak('trailing ' + v, '普通甲事\n' + v)
  for (const p of ['某日', '睡前', '饭后', '说起来', '说实话', '中秋那天'])
    noLeak('prefix ' + p, '普通甲事\n' + p + ' [私密] 乙事细节')
  const split = coll('普通甲事\n[私密] 乙事细节\n备注：普通丙事')
  assert.ok(split.some(r => r[1] === 'L1' && r[0].includes('普通甲事')), '普通行保留')
  assert.ok(split.some(r => r[1] === 'L3' && r[0].includes('乙事细节')))
})

test('收口3 误伤守卫：普通提及/否定/字段提及保持 L1', () => {
  for (const v of ['他说私密花园很好看', '讨论了私密话题的边界',
    '这条不私密：普通乙事', '不是私密记录：普通乙事', '他们关系很亲密',
    'L3级台风预警', '仅自己可见这个功能怎么用', '敏感肌护理记录',
    '保密协议签署了', '私人飞机租赁', '他提到[私密]这个词很好',
    '普通甲事\nprivate: L3 普通乙事', '普通甲事\n"private":true 普通乙事'])
    assert.ok(!coll(v).some(r => r[1] === 'L3'), v + ' ' + JSON.stringify(coll(v)))
})

test('收口4 限制形字段宁多护', () => {
  for (const v of ['{"private":"y","text":"乙事细节"} 普通丙事',
    '{"visible":"n","text":"乙事细节"} 普通丙事',
    '{"shared":"否","text":"乙事细节"} 普通丙事',
    '{"visibility":"just_me","text":"乙事细节"} 普通丙事',
    '{"visibility":"仅限本人","text":"乙事细节"} 普通丙事',
    '{"visibility":"非公开","text":"乙事细节"} 普通丙事',
    '{"visibleUsers":["我自己"],"text":"乙事细节"} 普通丙事',
    '{"private_flag":true,"text":"乙事细节"} 普通丙事',
    '{"who_can_see":"me","text":"乙事细节"} 普通丙事',
    '{"viewers_list":[],"text":"乙事细节"} 普通丙事'])
    noLeak('field ' + v, v)
  assert.equal(C.levelOfLegacy({ scope: 'private' }), 'L1', 'scope 口径不变')
  assert.equal(C.levelOfLegacy({ private: false }), 'L1')
  assert.equal(C.levelOfLegacy({ visibility: 'public' }), 'L1')
})

test('收口5 YAML 限制形/蛇形/tags 类别', () => {
  for (const v of ['is_confidential: true\ntext: 乙事细节',
    'is_hidden: true\ntext: 乙事细节', 'visible_users: []\ntext: 乙事细节',
    'audience: nobody\ntext: 乙事细节', 'visibility: 仅限本人\ntext: 乙事细节',
    'private: y\ntext: 乙事细节', 'categories:\n - 私密\ntext: 乙事细节',
    'keywords:\n - 私密\ntext: 乙事细节'])
    noLeak('yaml ' + v, v)
})

test('收口6 形状驱动递归 + 正文兜底 + days.events', () => {
  for (const k of ['foundItems', 'matchedMemories', 'queryResults',
    'retrieved', 'topMemories', 'structuredData', 'payload_data']) {
    const got = harv('{"level":"L3","' + k + '":[{"message":"乙事细节"}]}')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('乙事细节')), k)
  }
  for (const f of ['随想', '心事', '秘密', '回忆', 'reflection', 'dream']) {
    const got = harv('{"level":"L3","' + f + '":"乙事细节"} 普通丙事')
    assert.ok(got.some(r => r[1] === 'L3' && r[0].includes('乙事细节')), f)
  }
  const days = C.summariesFromLegacyMidTerm(
    { days: { '2026-12-25': { events: [{ text: '乙事细节', visibility: 'self' }] } } })
  assert.ok(days.some(r => r.level === 'L3' && (r.text || '').includes('乙事细节')),
    'days.events')
})
