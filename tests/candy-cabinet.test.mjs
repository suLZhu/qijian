// 糖果柜：空柜初始态/隔离/身份绑定/幂等/快照/合并拆分转移回收站/
// 随机摸不消耗/背面默认不露/备份登记/工具发现。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  CANDY_KEY, cabinetOf, cabinetWidgetView, emptyCabinet, jarFillLevel,
  normalizeCandyState, randomCandy, runCandyTool, candyToolSchemas,
} from '../src/candyCabinet.mjs'
import { isHeavyLocalKey } from '../src/idbStateStore.mjs'
import { isWholeBackupKey } from '../src/backups.mjs'
import { categoryOfLocalKey, splitFullPayload } from '../src/backupPlan.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'
import { normalizeMiniPhone } from '../src/miniPhone.mjs'

const A = { id: 'assistant-yanweixi', name: '晏未晞' }
const B = { id: 'assistant-yanshuo', name: '言朔' }
// 假真实消息库：私聊 + 群聊，resolver 只认这里的真实 ID/原文。
const MESSAGES = [
  { messageId: 'm-1', conversationId: 'conv-a', conversationTitle: '晚安', senderId: 'user', senderName: '顾惟', role: 'user', text: '今天也要早点睡', at: '2026-12-21T23:00:00.000Z', source: 'private' },
  { messageId: 'm-2', conversationId: 'conv-a', conversationTitle: '晚安', senderId: 'user', senderName: '顾惟', role: 'user', text: '今天也要早点睡', at: '2026-12-22T23:00:00.000Z', source: 'private' },
  { messageId: 'm-3', conversationId: 'circle:[]', conversationTitle: '三人群聊', senderId: B.id, senderName: B.name, role: 'assistant', text: '群里的一句', at: '2026-12-22T12:00:00.000Z', source: 'group' },
]
function harness() {
  let raw = null
  return {
    raw: () => raw,
    seed: text => { raw = text },
    run: (who, name, args, extra = {}) => runCandyTool(name, args, {
      assistantId: who,
      load: () => raw,
      save: async text => { raw = text },
      resolveMessage: ({ messageId, conversationId, quote }) => {
        if (messageId) return MESSAGES.find(row => row.messageId === messageId &&
          (!conversationId || row.conversationId === conversationId)) || null
        const hits = MESSAGES.filter(row => row.text === quote.trim())
        return hits.length ? hits[hits.length - 1] : null
      },
      ...extra,
    }),
  }
}
async function seedJarWithCandy(h, who = A.id) {
  const jar = await h.run(who, 'candy_jar', {
    operation: 'create', name: '晚安罐', theme: '他睡前说的话',
    appearance: { shape: 'apothecary', material: '玻璃', lid: '软木塞', label: '晚安', ribbon: '深蓝丝带', accentColor: '#445588' },
  })
  const candy = await h.run(who, 'candy_collect', {
    messageId: 'm-1', conversationId: 'conv-a', jarId: jar.jar.id,
    flavor: '蜂蜜牛奶', shape: 'heart',
    wrapper: { color: '#e8b4b8', pattern: 'dot' },
    note: '他困了还惦记我',
  })
  return { jar: jar.jar, candy: candy.candy }
}

test('铁律：初始空柜子+素材，无预建罐子、无预填情话感想', async () => {
  const cabinet = emptyCabinet()
  assert.equal(cabinet.jars.length, 0)
  assert.equal(cabinet.candies.length, 0)
  assert.equal(cabinet.decorations.length, 0)
  assert.equal(cabinet.shelves.length, 2)
  assert.equal(cabinet.decor.note, '')
  const h = harness()
  const view = await h.run(A.id, 'candy_cabinet', { operation: 'view' })
  assert.equal(view.jars.length, 0)
  assert.equal(view.totalCandies, 0)
  assert.match(view.note, /第一罐由你自己建/)
  // 源码不预填情感文案：空柜默认值里没有任何感想/情话字段内容。
  const source = readFileSync(new URL('../src/candyCabinet.mjs', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /note:\s*'[^']*(喜欢|爱你|想你)[^']*'/)
})

test('隔离：对方列不到、读不到、改不了我的罐与糖；身份不信模型传参', async () => {
  const h = harness()
  const { jar, candy } = await seedJarWithCandy(h)
  const theirs = await h.run(B.id, 'candy_cabinet', { operation: 'view' })
  assert.equal(theirs.jars.length, 0)
  assert.equal(theirs.totalCandies, 0)
  await assert.rejects(h.run(B.id, 'candy_piece', { operation: 'get', id: candy.id }), /找不到/)
  await assert.rejects(h.run(B.id, 'candy_jar', { operation: 'delete', id: jar.id }), /找不到/)
  await assert.rejects(h.run(B.id, 'candy_piece', { operation: 'transfer', id: candy.id, targetJarId: jar.id }), /找不到/)
  // 模型在 args 里冒充 owner/assistantId：仍只写进会话绑定的 B 的柜子。
  await h.run(B.id, 'candy_jar', { operation: 'create', name: '冒充罐', assistantId: A.id, ownerId: A.id })
  const mine = await h.run(A.id, 'candy_jar', { operation: 'list' })
  assert.equal(mine.jars.length, 1)
  assert.equal(mine.jars[0].name, '晚安罐')
  const bs = await h.run(B.id, 'candy_jar', { operation: 'list' })
  assert.equal(bs.jars.length, 1)
  assert.equal(bs.jars[0].name, '冒充罐')
})

test('快照：真实消息ID关联+原文/发送者/时间/会话；查不到不编造；重复文字可多颗', async () => {
  const h = harness()
  const { jar, candy } = await seedJarWithCandy(h)
  assert.equal(candy.snapshot.messageId, 'm-1')
  assert.equal(candy.snapshot.text, '今天也要早点睡')
  assert.equal(candy.snapshot.senderName, '顾惟')
  assert.equal(candy.snapshot.at, '2026-12-21T23:00:00.000Z')
  assert.equal(candy.snapshot.conversationTitle, '晚安')
  assert.equal(candy.note, '他困了还惦记我')
  // 同一句话另一条消息再做一颗；同一条消息也可以再做一颗。
  const again = await h.run(A.id, 'candy_collect', { messageId: 'm-2', jarId: jar.id, flavor: '蜂蜜牛奶' })
  const third = await h.run(A.id, 'candy_collect', { messageId: 'm-1', jarId: jar.id, flavor: '海盐' })
  assert.notEqual(again.candy.id, candy.id)
  assert.notEqual(third.candy.id, candy.id)
  // quote 原文整句核对到真实消息（最近一条）。
  const byQuote = await h.run(A.id, 'candy_collect', { quote: '今天也要早点睡', jarId: jar.id })
  assert.equal(byQuote.candy.snapshot.messageId, 'm-2')
  // 群聊消息可收藏，快照标来源。
  const group = await h.run(A.id, 'candy_collect', { messageId: 'm-3', jarId: jar.id })
  assert.equal(group.candy.snapshot.source, 'group')
  // 不存在的消息/对不上的 quote：报错，不落糖。
  await assert.rejects(h.run(A.id, 'candy_collect', { messageId: 'nope', jarId: jar.id }), /找不到这条真实消息/)
  await assert.rejects(h.run(A.id, 'candy_collect', { quote: '他从来没说过这句', jarId: jar.id }), /找不到这条真实消息/)
  const list = await h.run(A.id, 'candy_piece', { operation: 'list', jarId: jar.id })
  assert.equal(list.total, 5)
})

test('幂等：同 idempotencyKey 重试只做一颗，返回已有的', async () => {
  const h = harness()
  const jar = await h.run(A.id, 'candy_jar', { operation: 'create', name: '罐' })
  const first = await h.run(A.id, 'candy_collect', {
    messageId: 'm-1', jarId: jar.jar.id, idempotencyKey: 'collect-m1-1', flavor: '蜂蜜',
  })
  const retry = await h.run(A.id, 'candy_collect', {
    messageId: 'm-1', jarId: jar.jar.id, idempotencyKey: 'collect-m1-1', flavor: '蜂蜜',
  })
  assert.equal(retry.duplicate, true)
  assert.equal(retry.candy.id, first.candy.id)
  const list = await h.run(A.id, 'candy_piece', { operation: 'list' })
  assert.equal(list.total, 1)
  // 不同 key 同一句话：可以再做。
  const another = await h.run(A.id, 'candy_collect', {
    messageId: 'm-1', jarId: jar.jar.id, idempotencyKey: 'collect-m1-2',
  })
  assert.notEqual(another.candy.id, first.candy.id)
})

test('合并/拆分/转移/回收站：糖不丢，可恢复，彻底删只删回收站', async () => {
  const h = harness()
  const { jar, candy } = await seedJarWithCandy(h)
  const other = await h.run(A.id, 'candy_jar', { operation: 'create', name: '日常罐' })
  await h.run(A.id, 'candy_collect', { messageId: 'm-3', jarId: other.jar.id, flavor: '薄荷' })
  // 转移
  const moved = await h.run(A.id, 'candy_piece', {
    operation: 'transfer', id: candy.id, targetJarId: other.jar.id,
  })
  assert.equal(moved.candy.jarId, other.jar.id)
  // 拆分：把这颗分到新罐
  const split = await h.run(A.id, 'candy_jar', {
    operation: 'split', id: other.jar.id, candyIds: [candy.id], newName: '分出来的罐',
  })
  assert.equal(split.moved, 1)
  assert.equal(split.jar.candyCount, 1)
  // 合并：新罐并回晚安罐，源罐进回收站
  const merged = await h.run(A.id, 'candy_jar', {
    operation: 'merge', sourceJarId: split.jar.id, targetJarId: jar.id,
  })
  assert.equal(merged.moved, 1)
  assert.equal(merged.jar.candyCount, 1)
  let trash = await h.run(A.id, 'candy_jar', { operation: 'trash_list' })
  assert.equal(trash.total, 1)
  assert.equal(trash.trash[0].kind, 'jar')
  // 整罐进回收站：糖一起，恢复一起回来
  await h.run(A.id, 'candy_jar', { operation: 'delete', id: jar.id })
  let view = await h.run(A.id, 'candy_cabinet', { operation: 'view' })
  assert.equal(view.totalCandies, 1) // 只剩日常罐那颗
  const restored = await h.run(A.id, 'candy_jar', { operation: 'restore', id: jar.id })
  assert.equal(restored.restoredCandies, 1)
  view = await h.run(A.id, 'candy_cabinet', { operation: 'view' })
  assert.equal(view.totalCandies, 2)
  // 单颗进回收站+恢复+彻底删
  await h.run(A.id, 'candy_piece', { operation: 'delete', id: candy.id })
  const back = await h.run(A.id, 'candy_piece', { operation: 'restore', id: candy.id })
  assert.equal(back.candy.jarId, jar.id)
  await h.run(A.id, 'candy_piece', { operation: 'delete', id: candy.id })
  await h.run(A.id, 'candy_piece', { operation: 'purge', id: candy.id })
  await assert.rejects(h.run(A.id, 'candy_piece', { operation: 'restore', id: candy.id }), /回收站里没有/)
  trash = await h.run(A.id, 'candy_jar', { operation: 'trash_list' })
  assert.equal(trash.total, 1) // 只剩合并留下的空罐
})

test('随机摸不消耗；背面感想默认不露（列表/桌面组件），get 才看全；补记独立时间戳', async () => {
  const h = harness()
  const { jar, candy } = await seedJarWithCandy(h)
  const touched = await h.run(A.id, 'candy_random', {}, { random: () => 0 })
  assert.equal(touched.candy.id, candy.id)
  const after = await h.run(A.id, 'candy_piece', { operation: 'list' })
  assert.equal(after.total, 1) // 摸完糖还在
  assert.equal('note' in after.candies[0], false)
  assert.equal(after.candies[0].hasNote, true)
  const { state } = normalizeCandyState(h.raw())
  const widget = cabinetWidgetView(cabinetOf(state, A.id))
  const widgetJson = JSON.stringify(widget)
  assert.doesNotMatch(widgetJson, /他困了还惦记我/)
  assert.doesNotMatch(widgetJson, /今天也要早点睡/)
  assert.equal(widget.jars[0].candyCount, 1)
  assert.ok(widget.jars[0].fill > 0)
  // 补记：独立时间戳，不覆盖原感想
  const noted = await h.run(A.id, 'candy_piece', {
    operation: 'add_note', id: candy.id, note: '后来他真的早睡了',
  })
  assert.equal(noted.candy.note, '他困了还惦记我')
  assert.equal(noted.candy.notes.length, 1)
  assert.ok(noted.candy.notes[0].at)
  // 空柜摸空不报错
  const empty = await harness().run(B.id, 'candy_random', {})
  assert.equal(empty.candy, null)
  void jar
})

test('装修/层板/装饰自由摆放；删层板罐子挪层不丢糖；分页', async () => {
  const h = harness()
  const decorated = await h.run(A.id, 'candy_cabinet', {
    operation: 'decorate', material: '胡桃木', wallpaper: '星空',
    lighting: '小串灯', frameColor: '#6b4a35', note: '靠窗放',
  })
  assert.equal(decorated.decor.material, '胡桃木')
  const shelf = await h.run(A.id, 'candy_cabinet', { operation: 'shelf_add', name: '最上面' })
  const { jar } = await seedJarWithCandy(h)
  await h.run(A.id, 'candy_jar', { operation: 'move', id: jar.id, shelfId: shelf.shelf.id, position: 3 })
  const decor = await h.run(A.id, 'candy_cabinet', {
    operation: 'decor_add', kind: 'plant', label: '小多肉', shelfId: shelf.shelf.id, position: 0, size: 's',
  })
  assert.equal(decor.decoration.kind, 'plant')
  const removed = await h.run(A.id, 'candy_cabinet', { operation: 'shelf_remove', id: shelf.shelf.id })
  assert.match(removed.message, /糖一颗没丢/)
  const view = await h.run(A.id, 'candy_cabinet', { operation: 'view' })
  assert.equal(view.totalCandies, 1)
  assert.equal(view.jars[0].shelfId, view.shelves[0].id)
  // 分页
  for (let i = 0; i < 5; i++) {
    await h.run(A.id, 'candy_collect', { messageId: 'm-1', jarId: jar.id, flavor: '口味' + i })
  }
  const page1 = await h.run(A.id, 'candy_piece', { operation: 'list', limit: 2 })
  assert.equal(page1.candies.length, 2)
  assert.equal(page1.total, 6)
  assert.equal(page1.nextOffset, 2)
  const page2 = await h.run(A.id, 'candy_piece', { operation: 'list', limit: 2, offset: page1.nextOffset })
  assert.equal(page2.candies.length, 2)
  assert.notEqual(page2.candies[0].id, page1.candies[0].id)
})

test('渐满与随机纯函数；损坏状态拒绝读写不覆盖', async () => {
  assert.equal(jarFillLevel(0), 0)
  assert.ok(jarFillLevel(1) > 0 && jarFillLevel(1) < jarFillLevel(5))
  assert.equal(jarFillLevel(100), 1)
  const cabinet = emptyCabinet()
  assert.equal(randomCandy(cabinet), null)
  const h = harness()
  h.seed('{损坏的JSON')
  await assert.rejects(h.run(A.id, 'candy_cabinet', { operation: 'view' }), /损坏/)
  assert.equal(h.raw(), '{损坏的JSON')
  assert.equal(normalizeCandyState('{"cabinets":[]}').broken, true)
  assert.equal(normalizeCandyState(null).broken, false)
})

test('备份登记：重键+整体备份+分类归聊天，拼回不丢', () => {
  assert.equal(isHeavyLocalKey(CANDY_KEY), true)
  assert.equal(isWholeBackupKey(CANDY_KEY), true)
  assert.equal(categoryOfLocalKey(CANDY_KEY), 'chat')
  const payload = {
    app: 'qijian', kind: 'full', version: 1, exportedAt: '2026-12-22T00:00:00.000Z',
    data: { local: { [CANDY_KEY]: '{"version":1,"cabinets":{}}', 'ai-home.theme': 'x' }, server: {} },
  }
  const split = splitFullPayload(payload)
  assert.equal(split.chat.data.local[CANDY_KEY], '{"version":1,"cabinets":{}}')
})

test('工具发现：能力清单有糖果柜，挂载计划按意图带 candy_*', () => {
  const names = candyToolSchemas().map(tool => tool.function.name)
  assert.deepEqual(names, ['candy_cabinet', 'candy_jar', 'candy_collect', 'candy_piece', 'candy_random'])
  const caps = buildCapabilities({ toolNames: names })
  const candy = caps.categories.find(row => row.id === 'candy')
  assert.ok(candy)
  assert.match(candy.what, /不做任务、不汇报、不写进长期记忆/)
  assert.ok(candy.tools.every(tool => tool.available))
  const plan = createChatToolMountPlan(candyToolSchemas(), { text: '看看我的糖果柜' })
  const mounted = plan.schemas(false).map(tool => tool.function.name)
  assert.ok(mounted.some(name => name.startsWith('candy_')), mounted.join(','))
})

test('提示词明示：不自动识别/不做任务/不汇报/不写长期记忆（私聊+群聊+能力清单）', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const hits = app.match(/不做任务、不汇报、不写进长期记忆/g) || []
  assert.ok(hits.length >= 1)
  assert.match(app, /系统不会自动识别哪句值得收藏/)
  assert.match(app, /candyToolSchemas\(\)/)
  assert.match(app, /resolveCandySnapshot/)
})

test('小手机：candy 内置入口与桌面组件 variant=candy 不被清洗掉', () => {
  const state = normalizeMiniPhone(JSON.stringify({
    version: 1, activeSpaceId: 'space_1', openFolderId: null,
    spaces: {
      public: { id: 'public', assistantId: '', tabLabel: '○', items: [], wallpaper: {} },
      space_1: { id: 'space_1', assistantId: A.id, tabLabel: '01', wallpaper: {}, items: [
        { id: 'i1', type: 'icon', size: '1x1', props: { label: '糖果柜', action: { kind: 'builtin', target: 'candy' } } },
        { id: 'w1', type: 'widget', size: '2x2', props: { variant: 'candy', title: '我的糖果柜' } },
      ] },
      space_2: { id: 'space_2', assistantId: B.id, tabLabel: '02', items: [], wallpaper: {} },
    },
  }), [A, B])
  const items = state.spaces.space_1.items
  assert.equal(items[0].props.action.target, 'candy')
  assert.equal(items[1].props.variant, 'candy')
  assert.equal(items[1].props.emoji, '')
})

test('单个柜子形状坏：就地隔离保留原文、报错、不被下次保存覆盖', async () => {
  const brokenCabinet = { jars: '不是数组', candies: [{ id: 'c1', note: '原文别丢' }] }
  const h = harness()
  h.seed(JSON.stringify({ version: 1, cabinets: { [A.id]: brokenCabinet } }))
  const normalized = normalizeCandyState(h.raw())
  assert.equal(normalized.broken, false)
  assert.deepEqual(normalized.brokenCabinets, [A.id])
  assert.deepEqual(normalized.state.cabinets[A.id], brokenCabinet)
  // 坏柜本人的工具读写全拒（报错而非假空柜），原文不动。
  await assert.rejects(h.run(A.id, 'candy_cabinet', { operation: 'view' }), /隔离保留/)
  await assert.rejects(h.run(A.id, 'candy_jar', { operation: 'create', name: '新罐' }), /隔离保留/)
  assert.deepEqual(JSON.parse(h.raw()).cabinets[A.id], brokenCabinet)
  // 另一位照常建罐落盘，坏柜原文原样带走不被覆盖。
  const created = await h.run(B.id, 'candy_jar', { operation: 'create', name: '言朔的罐' })
  assert.equal(created.ok, true)
  const after = JSON.parse(h.raw())
  assert.deepEqual(after.cabinets[A.id], brokenCabinet)
  assert.equal(after.cabinets[B.id].jars.length, 1)
  assert.deepEqual(normalizeCandyState(h.raw()).brokenCabinets, [A.id])
  // 字符串形态的坏柜同样隔离；真空柜不误报。
  assert.deepEqual(
    normalizeCandyState(JSON.stringify({ cabinets: { [A.id]: '坏了' } })).brokenCabinets, [A.id])
  assert.deepEqual(normalizeCandyState(null).brokenCabinets, [])
  assert.deepEqual(normalizeCandyState('{"version":1,"cabinets":{}}').brokenCabinets, [])
  assert.throws(() => cabinetOf(normalized.state, A.id), /隔离保留/)
})

test('加载失败不装空柜：界面只认预热真值、露错误可重试（源码断言）', () => {
  const ui = readFileSync(new URL('../src/CandyCabinet.tsx', import.meta.url), 'utf8')
  assert.doesNotMatch(ui, /setWarmed\(true\);reload/)
  assert.match(ui, /const ready=idbStateWarmed\(\)/)
  assert.match(ui, /柜子暂时读不到，点开重试/)
  assert.match(ui, /重试加载/)
  assert.match(ui, /不是空柜子/)
})
