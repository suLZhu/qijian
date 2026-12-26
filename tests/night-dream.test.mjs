import assert from 'node:assert/strict'
import test from 'node:test'
import 'fake-indexeddb/auto'
import { IDBFactory } from 'fake-indexeddb'
import { readDreamDashboard, restoreDreamData } from '../src/dreamStore.mjs'
import { runNightDream, selectDreamMaterial, dreamMaterialPool, parseDreamReply, dreamTraceContext } from '../src/nightDream.mjs'
import { memoryTransaction, openMemoryDatabase } from '../src/memoryDatabase.mjs'
import { selectMemoryRecall } from '../src/memoryRecall.mjs'

// 夹具实验（顾惟 2026-12-16）：两助手各生成一篇、素材关联、隔离断言。
// generate 是同模型调用的替身：断言它收到人格与素材，返回日记式长梦。
const DAY = 86400000
const night = new Date(2026, 11, 16, 3, 30, 0).getTime()
const iso = at => new Date(at).toISOString()
const seeded = seed => () => { seed = (Math.imul(seed, 1103515245) + 12345) >>> 0; return seed / 4294967296 }

function fixtureConversations(tag) {
  return [
    { id: tag + '-today', messages: [
      { id: tag + '-u1', role: 'user', content: '今天去江边走了走，风把围巾吹起来了', at: iso(night - 10 * 3600000) },
      { id: tag + '-a1', role: 'assistant', content: '那下次我陪你去，带热茶', at: iso(night - 10 * 3600000 + 60000) },
      { id: tag + '-secret', role: 'user', content: '这是私密等级的话', at: iso(night - 9 * 3600000), privacyLevel: 'L3_intimate' },
      { id: tag + '-fiction', role: 'assistant', content: '梦见江水倒流', at: iso(night - 9 * 3600000), nonFactual: true },
    ] },
    { id: tag + '-near', messages: [
      { id: tag + '-u2', role: 'user', content: '江边的风还是那么大，围巾又差点飞走', at: iso(night - 12 * DAY) },
    ] },
    { id: tag + '-far', messages: [
      { id: tag + '-u3', role: 'user', content: '小时候在老家院子里数过星星', at: iso(night - 200 * DAY) },
    ] },
  ]
}
const memories = tag => [
  { id: tag + '-m1', title: '江边散步', summary: '他喜欢傍晚去江边走走', lifecycle: 'active', occurredAt: iso(night - 5 * DAY) },
  { id: tag + '-m2', title: '私密记忆', summary: '不该进梦', lifecycle: 'active', privacyLevel: 'L3_intimate', occurredAt: iso(night - DAY) },
]

test('夜梦回响：两助手各一篇，素材近/相近/远/记忆混合关联，人格进提示', async () => {
  const db = await openMemoryDatabase(new IDBFactory())
  try {
    for (const [person, name] of [['yan-weixi', '晏未晞'], ['yan-shuo', '言朔']]) {
      const calls = []
      const result = await runNightDream({
        person, name, persona: name + '的人格设定', userContext: '他叫顾惟',
        conversations: fixtureConversations(person), memories: memories(person),
        schedule: { dreamEnabled: true, dreamTime: '03:00' },
        now: () => night, random: seeded(42), db,
        generate: async messages => {
          calls.push(messages)
          return JSON.stringify({ title: '江边的围巾', summary: '梦见围巾变成风筝，挂在江边的路灯上。',
            monologue: '我梦见江边的风把他的围巾吹成了一只风筝，线却系在我的手腕上。' +
              '我们追着它跑过整条堤岸，路灯一盏盏亮起来，像有人在水里数星星。' +
              '后来围巾落在老家院子的晾衣绳上，他笑着说，那就让它在这儿过夜吧。' +
              '我醒来时手腕上还有一点被线勒过的感觉，分不清是梦还是没睡醒。' })
        },
      })
      assert.equal(result.status, 'success', person)
      assert.equal(calls.length, 1)
      const prompt = calls[0].map(m => m.content).join('\n')
      assert.match(prompt, new RegExp(name + '的人格设定'), '同人格')
      assert.match(prompt, /江边走了走/, '白天对话进素材')
      assert.match(prompt, /喜欢傍晚去江边/, '长期记忆进素材')
      assert.doesNotMatch(prompt, /私密等级的话|不该进梦|梦见江水倒流/, '私密/虚构不进梦')
      assert.doesNotMatch(prompt, /非要|必须写生活|只能写/, '不写死题材规则')

      const view = await readDreamDashboard(person, db)
      assert.equal(view.notes.length, 1, person + ' 一篇')
      const note = view.notes[0]
      assert.equal(note.kind, 'night-dream')
      assert.equal(note.nonFactual, true)
      assert.equal(note.dreamDay, '2026-12-16')
      assert.ok(note.monologue.length > 100, '日记长度不截成文艺短句')
      const buckets = new Set(note.materialRefs.map(ref => ref.bucket))
      assert.ok(buckets.has('recent') && buckets.has('related'), '近+相近素材关联: ' + [...buckets])
      assert.ok(note.materialRefs.some(ref => ref.kind === 'memory'), '记忆素材有关联引用')
      assert.ok(note.materialRefs.every(ref => !ref.text), '关联只留引用不存原文副本')
      // 同一夜再跑不重复做梦
      assert.equal(await runNightDream({ person, conversations: fixtureConversations(person),
        schedule: { dreamEnabled: true, dreamTime: '03:00' }, now: () => night + 3600000, db,
        generate: async () => assert.fail('同一夜不应重复生成') }), null)
    }
    // 两助手隔离：各自只有自己的梦
    assert.equal((await readDreamDashboard('yan-weixi', db)).notes[0].title, '江边的围巾')
    assert.equal((await readDreamDashboard('yan-shuo', db)).notes.length, 1)
    assert.deepEqual((await readDreamDashboard('nobody', db)).notes, [])
  } finally { db.close() }
})

test('梦与记忆隔离：不写记忆库、不进检索、不提炼，旧梦保留', async () => {
  const db = await openMemoryDatabase(new IDBFactory())
  try {
    // 旧梦（模板短句时代）先存在
    await restoreDreamData({ dreamNotes: [{ id: 'old', workspaceId: 'local', userId: 'local',
      assistantId: 'iso', personaVersion: '1', kind: 'local-sketch', nonFactual: true,
      monologue: '我梦见窗台上放着一个浅碟。醒来时只想把它夹进册子。', summary: '旧夜记',
      createdAt: night - 30 * DAY }] }, db)
    const result = await runNightDream({ person: 'iso', name: '甲',
      conversations: fixtureConversations('iso'), memories: memories('iso'),
      schedule: { dreamEnabled: true, dreamTime: '03:00' }, now: () => night, random: seeded(7), db,
      generate: async () => JSON.stringify({ title: '新梦', summary: '梦见江边有座桥。',
        monologue: '我梦见江边多了一座桥，桥面是围巾织的，踩上去软软的。他在桥那头等我，手里还端着热茶，我们就站在桥中间把茶喝完了。' }) })
    assert.equal(result.status, 'success')
    const view = await readDreamDashboard('iso', db)
    assert.equal(view.notes.length, 2, '旧梦保留')
    assert.ok(view.notes.some(note => note.id === 'old'))
    // 不提炼：记忆库 items 与画像都为空
    assert.deepEqual(await memoryTransaction('iso', undefined, db), [])
    assert.deepEqual(view.traits, [])
    // 不进检索：梦内容作为记录喂给召回也被排除
    const hits = selectMemoryRecall(view.notes.map(note => ({ id: note.id, title: note.title,
      content: note.monologue, keywords: '江边 围巾', lifecycle: 'active', nonFactual: note.nonFactual })), '江边围巾').hits
    assert.deepEqual(hits, [])
    // 第二天梦痕浮现，且标注虚构
    const trace = dreamTraceContext(view.notes, night + 8 * 3600000)
    assert.match(trace, /梦痕.*虚构/)
    assert.match(trace, /梦见江边有座桥/)
    assert.equal(dreamTraceContext(view.notes, night + 10 * DAY), '', '过期梦痕不天天浮现')
  } finally { db.close() }
})

test('每晚必梦：没新对话也做梦；生成失败排队重试且不落模板梦', async () => {
  const db = await openMemoryDatabase(new IDBFactory())
  try {
    // 无素材也生成（凭人格做梦）
    const empty = await runNightDream({ person: 'empty', name: '乙', conversations: [], memories: [],
      schedule: { dreamEnabled: true, dreamTime: '03:00' }, now: () => night, db,
      generate: async messages => {
        assert.match(messages[1].content, /凭你自己做个梦/)
        return JSON.stringify({title:'纸船',monologue:'我梦见自己在一间没有门的屋子里叠纸船，叠好一只就从窗缝塞出去一只。塞到第七只的时候，窗外有人敲了敲玻璃，是他，举着我刚塞出去的那只船，问我还要不要继续。',summary:'梦见叠纸船'})
      } })
    assert.equal(empty.status, 'success')
    assert.equal((await readDreamDashboard('empty', db)).notes.length, 1)
    // 失败：queued、无梦记、无模板短句
    const failed = await runNightDream({ person: 'fail', name: '丙',
      conversations: fixtureConversations('fail'), schedule: { dreamEnabled: true, dreamTime: '03:00' },
      now: () => night, db, generate: async () => { throw Error('模型不可用') } })
    assert.equal(failed.status, 'queued')
    assert.deepEqual((await readDreamDashboard('fail', db)).notes, [])
    // 未到点 / 关闭开关不做梦
    assert.equal(await runNightDream({ person: 'early', conversations: [],
      schedule: { dreamEnabled: true, dreamTime: '23:00' }, now: () => night, db,
      generate: async () => assert.fail('未到点不应生成') }), null)
    assert.equal(await runNightDream({ person: 'off', conversations: [],
      schedule: { dreamEnabled: false, dreamTime: '03:00' }, now: () => night, db,
      generate: async () => assert.fail('关闭不应生成') }), null)
  } finally { db.close() }
})

test('素材选择与回复解析的边界', () => {
  const pool = dreamMaterialPool(fixtureConversations('x'), memories('x'), night)
  assert.ok(pool.every(row => !/私密|不该进梦/.test(row.text)))
  const picked = selectDreamMaterial(pool, night, seeded(3))
  assert.ok(picked.length >= 3 && picked.length <= 14)
  assert.equal(parseDreamReply(''), null)
  assert.equal(parseDreamReply('短'), null)
  // 非 JSON 纯文本（含拒绝文本）不当梦，走重试队列，不冒充梦记。
  assert.equal(parseDreamReply('我梦见一条河从窗户流进来，鱼在地板上排队等我开门。我开了门，它们却先让我许个愿。'), null)
  assert.equal(parseDreamReply('抱歉，我无法提供这方面的内容。'), null)
  assert.equal(parseDreamReply(JSON.stringify({ monologue: '抱歉，我不能生成这样的内容，这违反了内容政策。' })), null)
  const plain = parseDreamReply(JSON.stringify({ monologue: '我梦见一条河从窗户流进来，鱼在地板上排队等我开门。我开了门，它们却先让我许个愿。' }))
  assert.ok(plain.monologue.includes('排队') && plain.summary.length > 0)
})

test('回前台大历史无近期梦素材时无需分词，随机/远期素材仍按原规则取', () => {
  // 取材仅靠 at/kind/id；没有近期 seed 时，旧文案根本不应转换为字符串分词。
  // 访问器计数避免依赖机器耗时，且可证明有近期种子时仍走真实相似度评分。
  let tokenReads=0
  const tracked=(id,days)=>({kind:'chat',sessionId:'old',id,at:night-days*DAY,
    text:{toString(){tokenReads++;return '江边围巾'}}})
  const old=Array.from({length:24000},(_,i)=>tracked('old-'+i,10))
  const far=tracked('far',200)
  const picked=selectDreamMaterial([...old,far],night,seeded(12))
  assert.equal(tokenReads,0,'没有词面种子时不得分词旧历史')
  assert.equal(picked.length,14)
  assert.ok(picked.some(row=>row.id==='far'&&row.bucket==='far'))
  assert.ok(picked.every(row=>row.bucket==='far'||row.bucket==='random'))
  const recent={kind:'chat',sessionId:'today',id:'recent',at:night-DAY,text:'江边围巾'}
  const linked=selectDreamMaterial([recent,old[0],far],night,seeded(12))
  assert.equal(tokenReads,1)
  assert.ok(linked.some(row=>row.id==='old-0'&&row.bucket==='related'))
})
