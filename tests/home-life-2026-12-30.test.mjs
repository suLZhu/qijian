// 冰箱贴 + 栖间邮局 + 收藏柜 + 公共页新排版（2026-12-30 整批验收）。
// 模拟真跑：三人身份走同一工具入口（私聊/群聊/自主回合共用
// runHomeTool，App 三面挂载由源码断言核对），定时/未来信靠注入 now
// 真结算，备份走瘦包白名单+合并恢复真函数。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  HOME_LIFE_KEY, applyHomeOperation, archivedNotes, emptyHomeLifeState,
  homeToolSchemas, inkOf, mergeHomeLifeValues, normalizeHomeLifeState,
  postDotCount, runHomeTool, searchHomeLife, settleHomeLife,
  visibleItems, visibleLetters, visibleNotes,
} from '../src/homeLife.mjs'
import { slimCategoryOfKey, isBackupBoundaryMergeKey, mergeBackupBoundaryValue, extractEmbeddedMedia, restoreEmbeddedMedia } from '../src/backupSlim.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'

const assistants = [
  { id: 'assistant-yan', name: '晏未晞' },
  { id: 'assistant-shuo', name: '言朔' },
]
const YAN = 'assistant-yan', SHUO = 'assistant-shuo', USER = 'user'
const T0 = new Date('2026-12-30T20:00:00+08:00')

function harness() {
  let raw = null
  const save = async text => { raw = text; return 'written' }
  const load = () => raw
  const run = (actorId, name, args, now = T0) =>
    runHomeTool(name, args, { actorId, assistants, userName: '顾惟', load, save, now })
  const state = () => normalizeHomeLifeState(raw).state
  return { run, state, raw: () => raw, setRaw: value => { raw = value } }
}

test('空状态首用：墙/邮局/柜子全空，不预填', async () => {
  const h = harness()
  const wall = await h.run(YAN, 'fridge_notes', { operation: 'list' })
  assert.equal(wall.total, 0)
  assert.match(wall.note, /墙还是空的/)
  const post = await h.run(YAN, 'post_office', { operation: 'list' })
  assert.equal(post.total, 0)
  assert.match(post.note, /邮局还是空的/)
  const cabinet = await h.run(YAN, 'collection_cabinet', { operation: 'list' })
  assert.equal(cabinet.total, 0)
  assert.match(cabinet.note, /柜子还是空的/)
  assert.deepEqual(emptyHomeLifeState().notes, [])
})

test('冰箱贴：三人贴便签笔迹色不同、可改，形式自由（文字/图片/手绘/贴纸）', async () => {
  const h = harness()
  const a = await h.run(YAN, 'fridge_notes', { operation: 'post', text: '今晚早点睡', paperColor: '#fdf3d8', width: 180, rotation: -6, x: 5, y: 10 })
  const b = await h.run(SHUO, 'fridge_notes', { operation: 'post', kind: 'sticker', sticker: '🌙', text: '晚安' })
  const c = await h.run(USER, 'fridge_notes', { operation: 'post', kind: 'image', image: 'https://example.com/fish.png', text: '鱼塘' })
  const d = await h.run(YAN, 'fridge_notes', { operation: 'post', kind: 'drawing', image: 'data:image/png;base64,iVBORw0KGgo=' })
  const inks = new Set([a.note.inkColor, b.note.inkColor, c.note.inkColor])
  assert.equal(inks.size, 3, '三人默认笔迹色不同')
  assert.equal(a.note.width, 180)
  assert.equal(a.note.rotation, -6)
  assert.equal(d.note.kind, 'drawing')
  // 改自己的笔迹色后新便签用新色
  await h.run(YAN, 'fridge_notes', { operation: 'set_ink', inkColor: '#123456' })
  const e = await h.run(YAN, 'fridge_notes', { operation: 'post', text: '新色' })
  assert.equal(e.note.inkColor, '#123456')
  assert.equal(inkOf(h.state(), SHUO, assistants), b.note.inkColor)
  // 墙上三人都能看全
  for (const actor of [YAN, SHUO, USER]) {
    assert.equal(visibleNotes(h.state(), actor, T0).length, 5)
  }
})

test('冰箱贴：拖动位置持久、追加他人便签、改自己不改别人', async () => {
  const h = harness()
  const a = await h.run(YAN, 'fridge_notes', { operation: 'post', text: '周五休息', x: 10, y: 10 })
  const moved = await h.run(YAN, 'fridge_notes', { operation: 'move', id: a.note.id, x: 55, y: 40, rotation: 8, width: 220 })
  assert.equal(moved.note.x, 55)
  const reloaded = normalizeHomeLifeState(h.raw()).state
  const row = reloaded.notes.find(note => note.id === a.note.id)
  assert.deepEqual([row.x, row.y, row.rotation, row.width], [55, 40, 8, 220], '位置持久')
  const appended = await h.run(SHUO, 'fridge_notes', { operation: 'append', id: a.note.id, text: '我也休息' })
  assert.equal(appended.note.appends.length, 1)
  assert.equal(appended.note.appends[0].authorName, '言朔')
  await assert.rejects(
    h.run(SHUO, 'fridge_notes', { operation: 'update', id: a.note.id, text: '改掉' }),
    /只能改自己的便签/)
  await assert.rejects(
    h.run(SHUO, 'fridge_notes', { operation: 'move', id: a.note.id, x: 1 }),
    /只能挪自己的便签/)
})

test('冰箱贴：定时便签到点才出现，未到点只有作者看得见', async () => {
  const h = harness()
  const appearAt = '2027-01-01T08:00:00+08:00'
  await h.run(YAN, 'fridge_notes', { operation: 'post', text: '新年快乐', appearAt })
  const before = new Date('2026-12-31T23:00:00+08:00')
  assert.equal(visibleNotes(h.state(), YAN, before).length, 1, '作者看得见自己的定时便签')
  assert.equal(visibleNotes(h.state(), USER, before).length, 0, '顾惟提前看不到')
  assert.equal(visibleNotes(h.state(), SHUO, before).length, 0)
  const after = new Date('2027-01-01T08:00:01+08:00')
  assert.equal(visibleNotes(h.state(), USER, after).length, 1, '到点出现')
  const list = await h.run(USER, 'fridge_notes', { operation: 'list' }, after)
  assert.equal(list.total, 1)
})

test('冰箱贴撤下规则：作者撤自己、顾惟撤任何留痕、助手不能撤另一位、固定要确认', async () => {
  const h = harness()
  const a = await h.run(YAN, 'fridge_notes', { operation: 'post', text: '甲' })
  const b = await h.run(SHUO, 'fridge_notes', { operation: 'post', text: '乙', pinned: true })
  await assert.rejects(
    h.run(YAN, 'fridge_notes', { operation: 'remove', id: b.note.id, confirmPinned: true }),
    /不能揭另一位/)
  await assert.rejects(
    h.run(SHUO, 'fridge_notes', { operation: 'remove', id: b.note.id }),
    /固定便签.*confirmPinned/)
  const removedByUser = await h.run(USER, 'fridge_notes',
    { operation: 'remove', id: b.note.id, confirmPinned: true })
  assert.equal(removedByUser.note.removedBy, USER)
  assert.equal(removedByUser.note.removedByName, '顾惟', '留痕谁揭的')
  assert.ok(removedByUser.note.archivedAt, '留痕何时')
  const removedOwn = await h.run(YAN, 'fridge_notes', { operation: 'remove', id: a.note.id })
  assert.equal(removedOwn.note.removedBy, YAN)
  assert.equal(visibleNotes(h.state(), USER, T0).length, 0)
  assert.equal(archivedNotes(h.state()).length, 2, '揭下进抽屉不销毁')
})

test('已揭下抽屉：翻看/搜索/贴回/永久删除进回收站再彻底删', async () => {
  const h = harness()
  const a = await h.run(YAN, 'fridge_notes', { operation: 'post', text: '鱼塘的水草长高了' })
  await h.run(YAN, 'fridge_notes', { operation: 'remove', id: a.note.id })
  const drawer = await h.run(USER, 'fridge_notes', { operation: 'drawer' })
  assert.equal(drawer.total, 1)
  const found = await h.run(USER, 'fridge_notes', { operation: 'search', query: '水草' })
  assert.equal(found.total, 1, '抽屉里能搜到')
  const repost = await h.run(USER, 'fridge_notes', { operation: 'repost', id: a.note.id })
  assert.equal(repost.note.archivedAt, null)
  assert.equal(visibleNotes(h.state(), USER, T0).length, 1, '重新贴回墙')
  await h.run(YAN, 'fridge_notes', { operation: 'remove', id: a.note.id })
  await assert.rejects(
    h.run(YAN, 'fridge_notes', { operation: 'trash', id: a.note.id }), /confirm/)
  await h.run(YAN, 'fridge_notes', { operation: 'trash', id: a.note.id, confirm: true })
  assert.equal(archivedNotes(h.state()).length, 0)
  assert.equal(h.state().notes[0].trashedAt !== null, true, '先进回收站')
  await h.run(YAN, 'fridge_notes', { operation: 'purge', id: a.note.id, confirm: true })
  assert.equal(h.state().notes.length, 0, '彻底删')
  assert.ok(h.state().purgedIds.includes(a.note.id), '留墓碑防旧备份带回')
})

test('邮局：未寄出抽屉隔离（另一位和顾惟都看不见、搜不到）', async () => {
  const h = harness()
  const draft = await h.run(YAN, 'post_office',
    { operation: 'compose', kind: 'letter', to: 'user', title: '秘密草稿', body: '还没想好' })
  for (const actor of [SHUO, USER]) {
    const list = await h.run(actor, 'post_office', { operation: 'list' })
    assert.equal(list.total, 0, actor + ' 看不到别人的草稿')
    const found = await h.run(actor, 'post_office', { operation: 'search', query: '秘密草稿' })
    assert.equal(found.total, 0, '搜不到')
    await assert.rejects(
      h.run(actor, 'post_office', { operation: 'read', id: draft.letter.id }), /看不到/)
  }
  const own = await h.run(YAN, 'post_office', { operation: 'list' })
  assert.equal(own.total, 1)
  assert.equal(own.letters[0].body, '还没想好')
})

test('邮局：未来信封存不可改、未到打不开、到日子送达+小圆点、样式真生效', async () => {
  const h = harness()
  const draft = await h.run(YAN, 'post_office', {
    operation: 'compose', kind: 'future', to: 'user', title: '给明年的你',
    body: '这是封存当时写定的话',
    style: { paper: '星空', envelope: '深蓝', stamp: '月亮', wax: '金蜡' },
  })
  const deliverAt = '2027-12-30T08:00:00+08:00'
  const sealed = await h.run(YAN, 'post_office',
    { operation: 'seal', id: draft.letter.id, deliverAt })
  assert.equal(sealed.letter.status, 'sealed')
  assert.equal(sealed.letter.body, '', '封存回执不带正文')
  assert.equal(sealed.letter.style.stamp, '月亮')
  await assert.rejects(
    h.run(YAN, 'post_office', { operation: 'update', id: draft.letter.id, body: '改掉' }),
    /封存.*改不了/)
  await assert.rejects(
    h.run(USER, 'post_office', { operation: 'read', id: draft.letter.id }), /打不开/)
  await assert.rejects(
    h.run(YAN, 'post_office', { operation: 'read', id: draft.letter.id }), /打不开/)
  assert.equal(postDotCount(h.state(), USER, T0), 0, '未到日子没圆点')
  // 搜索封存信只搜信封面，不搜正文
  assert.equal(searchHomeLife(h.state(), USER, '写定的话', T0).letters.length, 0)
  assert.equal(searchHomeLife(h.state(), USER, '给明年的你', T0).letters.length, 1)
  const later = new Date('2027-12-30T09:00:00+08:00')
  const list = await h.run(USER, 'post_office', { operation: 'list' }, later)
  assert.equal(list.unread, 1, '到日子小圆点亮')
  const read = await h.run(USER, 'post_office', { operation: 'read', id: draft.letter.id }, later)
  assert.equal(read.letter.body, '这是封存当时写定的话', '内容是当时写定的')
  assert.equal(read.letter.style.paper, '星空')
  await h.run(USER, 'post_office', { operation: 'mark_read', id: draft.letter.id }, later)
  assert.equal(postDotCount(h.state(), USER, later), 0)
  const album = await h.run(USER, 'post_office', { operation: 'album' }, later)
  assert.deepEqual(album.stamps.map(row => row.stamp), ['月亮'], '纪念邮册进册')
})

test('邮局：普通信即时送达、明信片收进收藏柜（共用物品套）', async () => {
  const h = harness()
  const draft = await h.run(SHUO, 'post_office', {
    operation: 'compose', kind: 'postcard', to: 'user', title: '海边',
    body: '风很大', style: { stamp: '小鱼' },
  })
  await h.run(SHUO, 'post_office', { operation: 'seal', id: draft.letter.id })
  assert.equal(postDotCount(h.state(), USER, T0), 1)
  const collected = await h.run(USER, 'post_office', { operation: 'collect', id: draft.letter.id })
  assert.equal(collected.item.kind, 'postcard')
  assert.equal(collected.item.creatorName, '言朔')
  assert.equal(collected.item.holderId, USER)
  assert.match(collected.item.provenance[0].event, /收到收藏/)
  const cabinet = await h.run(USER, 'collection_cabinet', { operation: 'list' })
  assert.equal(cabinet.total, 1, '明信片进了同一套收藏柜')
  const again = await h.run(USER, 'post_office', { operation: 'collect', id: draft.letter.id })
  assert.equal(again.item.id, collected.item.id, '重复收藏不增殖')
})

test('邮局包裹：物品随包裹封存，送达真转手（双方持有增减）', async () => {
  const h = harness()
  const draft = await h.run(YAN, 'post_office', {
    operation: 'compose', kind: 'parcel', to: 'user', title: '生日包裹',
    body: '拆开看看', itemName: '小木鱼', itemNote: '敲着玩',
  })
  // 包裹也可定送达日子（seal 带 deliverAt）
  const before = await h.run(YAN, 'collection_cabinet', { operation: 'list' })
  assert.equal(before.total, 1, '封存前物品在寄件人手里')
  await h.run(YAN, 'post_office',
    { operation: 'seal', id: draft.letter.id, deliverAt: '2027-01-05T08:00:00+08:00' })
  assert.equal(visibleItems(h.state(), USER).length, 0, '未送达收件人还没有')
  const later = new Date('2027-01-05T09:00:00+08:00')
  const mine = await h.run(USER, 'collection_cabinet', { operation: 'list' }, later)
  assert.equal(mine.total, 1, '送达后物品到收件人手里')
  assert.equal(mine.items[0].name, '小木鱼')
  assert.ok(mine.items[0].provenance.some(row => row.event === '包裹送达'))
  const sender = await h.run(YAN, 'collection_cabinet', { operation: 'list' }, later)
  assert.equal(sender.total, 0, '寄件人手里真减少')
})

test('收藏柜：创建/赠送/收藏/展示/来历/隔离/分享单件只读', async () => {
  const h = harness()
  const made = await h.run(YAN, 'collection_cabinet',
    { operation: 'create', name: '贝壳风铃', kind: 'souvenir', note: '海边捡的' })
  assert.equal(made.item.holderId, YAN)
  assert.equal((await h.run(SHUO, 'collection_cabinet', { operation: 'list' })).total, 0,
    '私人物品隔离')
  await assert.rejects(
    h.run(SHUO, 'collection_cabinet', { operation: 'get', id: made.item.id }), /看不到/)
  await h.run(YAN, 'collection_cabinet', { operation: 'share', id: made.item.id, to: '言朔' })
  const shared = await h.run(SHUO, 'collection_cabinet', { operation: 'get', id: made.item.id })
  assert.equal(shared.item.sharedWithMe, true, '分享单件才可见')
  await assert.rejects(
    h.run(SHUO, 'collection_cabinet', { operation: 'gift', id: made.item.id, to: 'user' }),
    /只读/)
  const gifted = await h.run(YAN, 'collection_cabinet',
    { operation: 'gift', id: made.item.id, to: 'user', note: '送你' })
  assert.equal(gifted.item.holderId, USER)
  assert.equal(gifted.item.provenance.length, 2, '来历记两笔')
  assert.equal((await h.run(YAN, 'collection_cabinet', { operation: 'list' })).total, 0)
  await h.run(USER, 'collection_cabinet', { operation: 'favorite', id: made.item.id, on: true })
  await h.run(USER, 'collection_cabinet', { operation: 'display', id: made.item.id, on: true })
  const got = await h.run(USER, 'collection_cabinet', { operation: 'get', id: made.item.id })
  assert.equal(got.item.favorite, true)
  assert.equal(got.item.displayed, true)
  assert.equal(got.item.creatorName, '晏未晞')
  const found = await h.run(USER, 'collection_cabinet', { operation: 'search', query: '风铃' })
  assert.equal(found.total, 1, '搜索能找到物品')
})

test('搜索：便签/信/物品都能找到，别人的草稿与私人物品搜不到', async () => {
  const h = harness()
  await h.run(YAN, 'fridge_notes', { operation: 'post', text: '桂花开了' })
  const draft = await h.run(YAN, 'post_office',
    { operation: 'compose', kind: 'letter', to: 'user', title: '桂花信', body: '桂花香' })
  await h.run(YAN, 'post_office', { operation: 'seal', id: draft.letter.id })
  await h.run(YAN, 'collection_cabinet',
    { operation: 'create', name: '桂花糖', giveTo: 'user' })
  const found = searchHomeLife(h.state(), USER, '桂花', T0)
  assert.equal(found.notes.length, 1)
  assert.equal(found.letters.length, 1)
  assert.equal(found.items.length, 1)
})

test('备份：瘦包白名单含新键，导出恢复往返，合并恢复逐条并集不覆盖', async () => {
  assert.equal(slimCategoryOfKey(HOME_LIFE_KEY), 'chat')
  assert.equal(isBackupBoundaryMergeKey(HOME_LIFE_KEY), true)
  const h = harness()
  await h.run(YAN, 'fridge_notes', { operation: 'post', text: '备份里的便签' })
  const exported = h.raw()
  // 往返：恢复到空机
  const restored = mergeBackupBoundaryValue(HOME_LIFE_KEY, null, exported)
  assert.equal(normalizeHomeLifeState(restored).state.notes.length, 1)
  // 合并：本机备份后新贴一张，旧包恢复不盖掉
  await h.run(SHUO, 'fridge_notes', { operation: 'post', text: '备份后新贴的' })
  const merged = mergeHomeLifeValues(h.raw(), exported)
  const notes = normalizeHomeLifeState(merged).state.notes
  assert.equal(notes.length, 2, '逐条并集，新贴的不丢')
  // 同 id 较新胜
  const state = h.state()
  state.notes[0].text = '改过的'
  state.notes[0].updatedAt = '2027-01-01T00:00:00.000Z'
  const merged2 = normalizeHomeLifeState(
    mergeHomeLifeValues(JSON.stringify(state), exported)).state
  assert.equal(merged2.notes.find(row => row.id === state.notes[0].id).text, '改过的')
  // 墓碑：彻底删的便签不被旧包带回
  const purged = h.state()
  const victim = purged.notes[0].id
  purged.notes = purged.notes.filter(row => row.id !== victim)
  purged.purgedIds = [victim]
  const merged3 = normalizeHomeLifeState(
    mergeHomeLifeValues(JSON.stringify(purged), exported)).state
  assert.ok(!merged3.notes.some(row => row.id === victim))
  // 形状坏抛错不静默覆盖
  assert.throws(() => mergeHomeLifeValues(h.raw(), '{坏了'), /格式无效/)
})

test('失败明示：落盘失败不假成功，损坏数据拒绝读写', async () => {
  await assert.rejects(
    runHomeTool('fridge_notes', { operation: 'post', text: 'x' }, {
      actorId: YAN, assistants, userName: '顾惟',
      load: () => null, save: async () => 'superseded', now: T0,
    }), /未保存/)
  await assert.rejects(
    runHomeTool('fridge_notes', { operation: 'list' }, {
      actorId: YAN, assistants, userName: '顾惟',
      load: () => '{损坏', save: async () => 'written', now: T0,
    }), /数据损坏/)
  assert.equal(normalizeHomeLifeState('{"notes":{}}').broken, true)
  assert.equal(normalizeHomeLifeState(null).broken, false, '真空与读不到分清')
})

test('capabilities 说明书与真工具对账', () => {
  const names = homeToolSchemas().map(row => row.function.name)
  assert.deepEqual(names, ['fridge_notes', 'post_office', 'collection_cabinet'])
  const caps = buildCapabilities({ toolNames: names, submittedNames: names })
  const row = caps.categories.find(item => item.id === 'home-life')
  assert.ok(row, 'capabilities 有冰箱贴/邮局/收藏柜类别')
  assert.deepEqual(row.tools.map(tool => tool.name), names)
  assert.ok(row.tools.every(tool => tool.available && tool.submitted))
  assert.match(row.what, /未寄出抽屉只有你自己看得见/)
  assert.match(row.what, /封存后送达前谁都打不开/)
})

test('工具按需挂载意图：说冰箱贴/寄信/收藏柜能挂上真工具', () => {
  const tools = homeToolSchemas().map(row => ({
    type: 'function',
    function: { name: row.function.name, description: row.function.description, parameters: row.function.parameters },
  }))
  for (const [text, name] of [
    ['帮我贴一张冰箱贴', 'fridge_notes'],
    ['我想寄一封未来信', 'post_office'],
    ['看看我的收藏柜', 'collection_cabinet'],
  ]) {
    const plan = createChatToolMountPlan(tools, { text, routes: new Map(), remembered: [], deniedNames: new Set(), allowLookup: true })
    const submitted = plan.schemas().map(tool => tool.function.name)
    const looked = plan.lookup(name).loaded.map(row => row.name)
    assert.ok(submitted.includes(name) || looked.includes(name),
      text + ' 应能挂上或查到 ' + name + '，实际提交 ' + JSON.stringify(submitted))
  }
})

test('App 三面挂载源码断言：私聊/自主、群聊都挂真工具并执行', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /openAITools\.push\(\.\.\.studyToolSchemas\(\),\.\.\.candyToolSchemas\(\),\.\.\.homeToolSchemas\(\)/,
    '私聊/自主回合挂载')
  assert.match(app, /const studyTools=prefs\.toolsEnabled\?\[\.\.\.studyToolSchemas\(\),\.\.\.candyToolSchemas\(\),\.\.\.homeToolSchemas\(\)/,
    '群聊挂载')
  assert.equal((app.match(/runHomeTool\(/g) || []).length, 2, '私聊与群聊两处执行')
  assert.match(app, /const homeTool=isHomeTool\(call\.function\.name\)/)
})

test('公共页排版源码断言：窗口+一周带+网格顺序，整月日历撤下', () => {
  const home = readFileSync(new URL('../src/HomeLife.tsx', import.meta.url), 'utf8')
  const desktop = readFileSync(new URL('../src/PhoneDesktop.tsx', import.meta.url), 'utf8')
  const circle = readFileSync(new URL('../src/CompanionCircle.tsx', import.meta.url), 'utf8')
  assert.match(home, /qj-fridge-window-tag">冰箱贴/, '右下角小标签')
  assert.doesNotMatch(home, /看看全部/, '没有看看全部')
  assert.match(home, /qj-week-month-num/, '月份大数字在右')
  assert.match(home, /今日待办·/, '今日待办真数据文案')
  assert.match(home, /readPublicCalendar/, '接现有日历待办源')
  assert.doesNotMatch(circle, /PhoneCalendar|MiniCalendar/, '整月日历撤下')
  const grid = desktop.indexOf('{publicSugar}{publicCoread}')
  const order = desktop.slice(grid, grid + 160)
  assert.match(order, /publicSugar.*publicCoread.*publicDreamApp.*publicGames.*publicPost.*publicCabinet/,
    '第一行糖罐共读夜梦游戏屋，第二行邮局收藏柜')
  assert.match(desktop, /qj-post-dot/, '邮局小圆点')
  assert.match(desktop, /builtin:'fridge'/, '点窗口进整面墙')
  // 底栏四图标不动
  assert.match(desktop, /publicRowApps\.map/)
  assert.match(desktop, /RelayBalanceWidget dock/)
})

test('主题包零触碰相关：新图标走 IconImage/物件图，无内联 svg', () => {
  const home = readFileSync(new URL('../src/HomeLife.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(home, /<svg/, '界面无内联 svg')
  const css = readFileSync(new URL('../src/PhoneObjectIcon.css', import.meta.url), 'utf8')
  assert.match(css, /data-object="post"/)
  assert.match(css, /data-object="cabinet"/)
})

test('界面操作与工具同一入口（顾惟身份）', () => {
  const state = emptyHomeLifeState()
  const ctx = { actorId: USER, assistants, userName: '顾惟', now: T0 }
  const posted = applyHomeOperation(state, 'fridge_notes',
    { operation: 'post', text: '界面贴的' }, ctx)
  assert.equal(posted.changed, true)
  assert.equal(state.notes[0].authorName, '顾惟')
  settleHomeLife(state, T0)
})

test('便签图片进备份池、缺图明示、文字照常恢复', async () => {
  const h = harness()
  const png = 'data:image/png;base64,' + Buffer.from('fake-png-bytes-'.repeat(16)).toString('base64')
  await h.run(YAN, 'fridge_notes', { operation: 'post', kind: 'image', image: png, text: '鱼塘照片' })
  const { local, media } = await extractEmbeddedMedia({ [HOME_LIFE_KEY]: h.raw() })
  assert.equal(media.length, 1, '图片抽进池')
  assert.ok(!local[HOME_LIFE_KEY].includes('data:image'), '包里只留引用')
  const hit = new Map(media.map(m => [m.hash, { bytes: m.bytes, mime: m.mime }]))
  const back = restoreEmbeddedMedia(local, hit)
  assert.equal(back.missing.length, 0)
  assert.ok(back.local[HOME_LIFE_KEY].includes('data:image/png'), '恢复换回图片')
  const gone = restoreEmbeddedMedia(local, new Map())
  assert.equal(gone.missing.length, 1, '缺图明示不静默')
  assert.ok(gone.local[HOME_LIFE_KEY].includes('鱼塘照片'), '缺图时文字照常')
})

test('旧包没有这一键时合并恢复不删现有便签信件物品', () => {
  const current = JSON.stringify({ version: 1, ink: {}, purgedIds: [],
    notes: [{ id: 'n1', authorId: YAN, authorName: '晏未晞', kind: 'text', text: '新便签',
      createdAt: T0.toISOString(), updatedAt: T0.toISOString() }],
    letters: [], items: [] })
  // 旧包缺键：合并入口不被调用、当前值原样保留（边界合并语义）；
  // 旧包带空值合并也不清掉现有条目。
  const merged = JSON.parse(mergeBackupBoundaryValue(HOME_LIFE_KEY, current,
    JSON.stringify({ version: 1, notes: [], letters: [], items: [], ink: {}, purgedIds: [] })))
  assert.equal(merged.notes.length, 1, '空旧包不误删')
  assert.equal(merged.notes[0].text, '新便签')
})

test('三页报错进诊断：失败提示走 useFailureNotice→recordUserNotice', () => {
  const ui = readFileSync(new URL('../src/HomeLife.tsx', import.meta.url), 'utf8')
  for (const source of ['冰箱贴', '栖间邮局', '收藏柜'])
    assert.ok(ui.includes("useHomeLife(assistants,userName,'" + source + "')"), source)
  assert.ok(ui.includes('useFailureNotice(source)'))
  const hook = readFileSync(new URL('../src/useFailureNotice.ts', import.meta.url), 'utf8')
  assert.match(hook, /recordUserNotice/)
  // 界面 act 失败 setError 明示并重读，不吞、不假成功。
  assert.ok(ui.includes("setError(String((e as Error)?.message||e))"))
})

test('复扫P1：未到点定时便签揭下进抽屉也不露给另一位和顾惟', async () => {
  const h = harness()
  const note = (await h.run(YAN, 'fridge_notes',
    { operation: 'post', text: '惊喜秘密', appearAt: '2027-06-01T00:00:00+08:00' })).note
  await h.run(YAN, 'fridge_notes', { operation: 'remove', id: note.id })
  for (const actor of [SHUO, USER]) {
    const drawer = await h.run(actor, 'fridge_notes', { operation: 'drawer' })
    assert.ok(!JSON.stringify(drawer).includes('惊喜秘密'), actor + ' 抽屉不露')
    await assert.rejects(h.run(actor, 'fridge_notes', { operation: 'repost', id: note.id }))
    await assert.rejects(h.run(actor, 'fridge_notes', { operation: 'trash', id: note.id, confirm: true }))
  }
  const mine = await h.run(YAN, 'fridge_notes', { operation: 'drawer' })
  assert.ok(JSON.stringify(mine).includes('惊喜秘密'), '作者自己抽屉可见')
})

test('复扫P1：包裹物品未送达期间锁定，不能转手/分享/删，送达真转手', async () => {
  const h = harness()
  const letter = (await h.run(YAN, 'post_office',
    { operation: 'compose', kind: 'parcel', to: USER, body: '给你', itemName: '小贝壳' })).letter
  const itemId = h.state().letters[0].itemId
  await assert.rejects(h.run(YAN, 'collection_cabinet', { operation: 'gift', id: itemId, to: SHUO }), /包裹/)
  await h.run(YAN, 'post_office',
    { operation: 'seal', id: letter.id, deliverAt: '2027-01-01T08:00:00+08:00' })
  await assert.rejects(h.run(YAN, 'collection_cabinet', { operation: 'gift', id: itemId, to: SHUO }), /包裹/)
  await assert.rejects(h.run(YAN, 'collection_cabinet', { operation: 'share', id: itemId, to: SHUO }), /包裹/)
  await assert.rejects(h.run(YAN, 'collection_cabinet', { operation: 'trash', id: itemId }), /包裹/)
  assert.equal((await h.run(SHUO, 'collection_cabinet', { operation: 'list' })).total, 0)
  assert.equal((await h.run(USER, 'collection_cabinet', { operation: 'list' })).total, 0, '收件人送达前看不到')
  const after = await h.run(USER, 'collection_cabinet', { operation: 'list' },
    new Date('2027-01-02T08:00:00+08:00'))
  assert.equal(after.total, 1, '送达后在收件人柜里')
  assert.equal(after.items[0].holderId, USER)
})

test('复扫P1：赠送清掉旧分享，合并恢复并集保留两边追加与来历', async () => {
  const h = harness()
  const item = (await h.run(YAN, 'collection_cabinet', { operation: 'create', name: '私人物' })).item
  await h.run(YAN, 'collection_cabinet', { operation: 'share', id: item.id, to: SHUO })
  await h.run(YAN, 'collection_cabinet', { operation: 'gift', id: item.id, to: USER })
  assert.equal((await h.run(SHUO, 'collection_cabinet', { operation: 'list' })).total, 0,
    '旧分享不跟到新持有人')
  const ctx = actorId => ({ actorId, assistants, userName: '顾惟', now: T0 })
  const base = emptyHomeLifeState()
  const note = applyHomeOperation(base, 'fridge_notes', { operation: 'post', text: '底' }, ctx(YAN)).result.note
  const left = JSON.parse(JSON.stringify(base)), right = JSON.parse(JSON.stringify(base))
  applyHomeOperation(left, 'fridge_notes', { operation: 'append', id: note.id, text: '左边追加' },
    { ...ctx(SHUO), now: new Date(T0.getTime() + 1000) })
  applyHomeOperation(right, 'fridge_notes', { operation: 'append', id: note.id, text: '右边追加' },
    { ...ctx(USER), now: new Date(T0.getTime() + 2000) })
  const merged = JSON.parse(mergeHomeLifeValues(JSON.stringify(left), JSON.stringify(right)))
  assert.deepEqual(merged.notes[0].appends.map(row => row.text).sort(), ['右边追加', '左边追加'])
})

test('复扫P1：便签回收站可恢复，墙上不能绕过揭下直接删', async () => {
  const h = harness()
  const note = (await h.run(YAN, 'fridge_notes', { operation: 'post', text: '会回来' })).note
  await assert.rejects(h.run(YAN, 'fridge_notes', { operation: 'trash', id: note.id, confirm: true }), /先揭下/)
  await h.run(YAN, 'fridge_notes', { operation: 'remove', id: note.id })
  await h.run(YAN, 'fridge_notes', { operation: 'trash', id: note.id, confirm: true })
  await h.run(YAN, 'fridge_notes', { operation: 'restore', id: note.id })
  const drawer = await h.run(YAN, 'fridge_notes', { operation: 'drawer' })
  assert.ok(JSON.stringify(drawer).includes('会回来'), '恢复回抽屉')
})
