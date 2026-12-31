// 审计高风险 2/4/3 故障探针+回归（d6e6db4 工单）：
// 2 私密意图入队绑定、退后台/切窗不降级不扩大；
// 4 持久确认成功才 dispatch，失败可见可恢复不自动重复，删除不抢先丢待发；
// 3 瘦备份恢复与待发送队列事务同步，恢复后不自动发送未确认，
//   衍生：空历史水合、孤儿队列不堵自主、群页未打开队列也跑。
// 假数据+假存储，真机/真实供应商未验。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {
  makePending, setPending, pendingQueue, pendingScopeKey,
  savePendingSends, loadPendingSends, patchPendingText, PENDING_STORAGE_KEY,
  markNeedsReview, takePendingBatch, persistPendingBatchForDispatch,
  pendingBatchPrivacyIntent,
} from '../src/pendingSend.mjs'
import {
  enqueueCircleJob, saveCircleQueue, loadCircleQueue, recoverCircleQueue,
  persistCircleBatchForDispatch, CIRCLE_QUEUE_KEY,
} from '../src/circleQueue.mjs'
import {executeBackupRestore} from '../src/backupRestore.mjs'
import {clearRestoreCommittedForTests} from '../src/restoreWriteGate.mjs'

const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')
class Storage {
  constructor(seed = {}) { this.map = new Map(Object.entries(seed)) }
  get length() { return this.map.size }
  key(i) { return [...this.map.keys()][i] ?? null }
  getItem(k) { return this.map.has(k) ? this.map.get(k) : null }
  setItem(k, v) { this.map.set(k, String(v)) }
  removeItem(k) { this.map.delete(k) }
}
const convs = (owner, messages, id = 'c1') => JSON.stringify({
  [owner]: [{id, title: 't', messages, updatedAt: '2026-12-30T00:00:00.000Z'}],
})
const bubble = (item, extra = {}) => ({
  id: item.bubbleId, role: 'user', content: item.text,
  at: '2026-12-31T00:00:00.000Z', attachments: [], ...extra,
})

// ── 2 私密意图绑定 ──────────────────────────────────────────────
test('2 私密意图与来源入队绑定、落盘往返不丢，编辑可改绑', () => {
  const item = makePending('我想和你聊聊亲密的话题', [], {
    assistantId: 'yan', conversationId: 'c1', id: 'p1', now: 1, bubbleShown: true,
    privacyIntent: 'L3_intimate', intentSource: 'direct',
  })
  assert.equal(item.privacyIntent, 'L3_intimate')
  assert.equal(item.intentSource, 'direct')
  const storage = new Storage()
  savePendingSends(storage, setPending({}, item))
  const loaded = pendingQueue(loadPendingSends(storage), 'yan', 'c1')[0]
  assert.equal(loaded.privacyIntent, 'L3_intimate', '重启后意图不丢')
  assert.equal(loaded.intentSource, 'direct')
  // 非私密来源不伪造意图；非法意图值不落盘
  const plain = makePending('吃饭了吗', [], {
    assistantId: 'yan', conversationId: 'c1', id: 'p2', now: 2, bubbleShown: true,
    intentSource: 'quick-reply',
  })
  assert.equal(plain.privacyIntent, undefined)
  assert.equal(plain.intentSource, 'quick-reply')
  const bogus = makePending('x', [], {
    assistantId: 'yan', conversationId: 'c1', id: 'p3', now: 3,
    privacyIntent: 'everything', intentSource: 'model-said-so',
  })
  assert.equal(bogus.privacyIntent, undefined, '非法意图不绑定')
  assert.equal(bogus.intentSource, undefined, '非法来源不绑定')
  // 编辑排队气泡改绑意图（改成私密/改回日常都以编辑时判定为准）
  let store = setPending({}, plain)
  store = patchPendingText(store, 'yan', 'c1', '我想和你聊聊亲密的话题', 'p2',
    {privacyIntent: 'L3_intimate', intentSource: 'direct'})
  assert.equal(pendingQueue(store, 'yan', 'c1')[0].privacyIntent, 'L3_intimate')
  store = patchPendingText(store, 'yan', 'c1', '还是聊吃饭吧', 'p2',
    {privacyIntent: null, intentSource: 'direct'})
  assert.equal(pendingQueue(store, 'yan', 'c1')[0].privacyIntent, undefined)
})

test('2 接线：入队时判定绑定，flush 不再靠前台状态决定私密，重生/继续认原标记', () => {
  const app = src('App.tsx')
  assert.match(app, /privacyIntent/, '队列绑定私密意图')
  assert.match(app, /intentSource/, '绑定意图来源')
  // flush 整批任一私密意图 → 整批私密（最严口径，不拆批扩大权限）
  assert.match(app, /pendingBatch.*privacyIntent|privacyIntent.*pendingBatch/s)
  // 重生/继续/编辑重发：原用户/原回复带 L3 标记即私密回合
  assert.match(app, /regenerate[\s\S]{0,400}privacyIntent|privacyIntent[\s\S]{0,400}regenerate/)
  // 持久标记只保护；已组装私密召回的请求在离开当前会话后拒绝发送。
  assert.match(app, /privateRecallAllowed&&!currentMemoryScope\(\)/)
  assert.match(app, /const privateTurn=privacy\.protectedTurn/)
  assert.match(app, /const privateRecallAllowed=privacy\.allowRecall/)
})

// ── 4 持久确认才 dispatch ───────────────────────────────────────
test('4 接线：私聊 markNeedsReview 落盘失败不 dispatch，失败转等待确认可见', () => {
  const app = src('App.tsx')
  assert.match(app, /function commitPending\(next: PendingStore\): boolean/)
  assert.match(app, /persistPendingBatchForDispatch\(\s*localStorage, pendingSendsRef\.current, assistantId, conversationId, batchIds\)/,
    'flush 先确认持久化，失败不进 send')
  assert.match(app, /if \(!gate\.ok\) \{[\s\S]{0,400}return\s*\}/, '落盘失败直接返回不 dispatch')
  // 入队落盘失败：不自动触发，转等待确认由用户确认重试
  assert.match(app, /enqueuePendingFor[\s\S]{0,1600}commitPending\(setPending/)
  // 删除会话：先持久化删除才清队列（不抢先丢待发），清队列失败队列转待审不复活自动发
  const drawer = app.slice(app.indexOf('async function drawerDelete'))
  assert.ok(drawer.indexOf('persistConversationsNow') < drawer.indexOf('clearPending'),
    'drawerDelete 先落盘删会话再清队列')
})

test('4 接线：群聊 running 落盘失败不 dispatch，删除顺序同私聊', () => {
  const circle = src('CompanionCircle.tsx')
  assert.match(circle, /function persistQueue\(jobs:CircleQueueJob\[\],durable=true\):boolean/)
  assert.match(circle, /persistCircleBatchForDispatch\(localStorage,queueStorageKey\(\),queueRef\.current,batchIds\)/,
    'pump 先确认持久化，失败不进 runGroupTurn')
  assert.match(circle, /if\(!gate\.ok\)\{[\s\S]{0,300}return/, '落盘失败不 dispatch')
  // 群聊删除：历史落盘确认后才撤队列（既有顺序保留），撤队列失败转待审
  assert.match(circle, /await receipt[\s\S]{0,900}persistQueue\(queueRef\.current\.filter/)
})

test('4 模拟私/群：持久写失败不 dispatch、本会话不自动重复，成功才放行', () => {
  const quota = () => { throw Object.assign(new Error('quota'), {name: 'QuotaExceededError'}) }
  // 私聊：存储仍 pending（原始意图），内存转 needs_review 自动路径取不到
  const storage = new Storage()
  let store = setPending({}, makePending('别重复发我', [], {
    assistantId: 'yan', conversationId: 'c1', id: 'p1', now: 1, bubbleShown: true,
    privacyIntent: 'L3_intimate', intentSource: 'direct'}))
  savePendingSends(storage, store)
  const failing = {getItem: k => storage.getItem(k), setItem: quota, removeItem: k => storage.removeItem(k)}
  const gate = persistPendingBatchForDispatch(failing, store, 'yan', 'c1', ['p1'])
  assert.equal(gate.ok, false, '落盘失败不放行 dispatch')
  assert.equal(pendingQueue(gate.store, 'yan', 'c1')[0].status, 'needs_review')
  assert.deepEqual(takePendingBatch(gate.store, 'yan', 'c1'), [], '本会话不自动重复')
  assert.equal(pendingQueue(loadPendingSends(storage), 'yan', 'c1')[0].status, 'pending',
    '存储旧 pending 只是原始意图未被接住')
  assert.equal(pendingBatchPrivacyIntent(pendingQueue(gate.store, 'yan', 'c1')), 'L3_intimate')
  // 清理空间后用户确认：落盘成功才放行，存储已是 needs_review 防重启重发
  const gate2 = persistPendingBatchForDispatch(storage, gate.store, 'yan', 'c1', ['p1'])
  assert.equal(gate2.ok, true)
  assert.equal(pendingQueue(loadPendingSends(storage), 'yan', 'c1')[0].status, 'needs_review')
  // 群聊同口径
  const gStorage = new Storage()
  let jobs = enqueueCircleJob([], {id: 'g1', userMessageId: 'g1', targetIds: ['yan'], createdAt: 1})
  saveCircleQueue(gStorage, 'gk', jobs)
  const gFailing = {getItem: k => gStorage.getItem(k), setItem: quota, removeItem: k => gStorage.removeItem(k)}
  const gGate = persistCircleBatchForDispatch(gFailing, 'gk', jobs, ['g1'])
  assert.equal(gGate.ok, false)
  assert.equal(gGate.jobs[0].status, 'needs_review')
  assert.equal(loadCircleQueue(gStorage, 'gk')[0].status, 'pending')
  const gGate2 = persistCircleBatchForDispatch(gStorage, 'gk', gGate.jobs, ['g1'])
  assert.equal(gGate2.ok, true)
  assert.equal(loadCircleQueue(gStorage, 'gk')[0].status, 'running', 'dispatch 前 running 已落盘')
})

// ── 3 恢复与队列同步 ────────────────────────────────────────────
const groupKey = JSON.stringify(['shuo', 'yan'])
const groupQueueKey = CIRCLE_QUEUE_KEY + '.' + groupKey
const groupChatKey = 'ai-home.companionCircle.chat.v1.' + groupKey

function seedQueues(storage, {validBubble = true} = {}) {
  const valid = makePending('备份里就有的待发', [], {
    assistantId: 'yan', conversationId: 'c1', id: 'valid', now: 1, bubbleShown: true})
  const orphan = makePending('备份之后已经回滚的待发内容', [], {
    assistantId: 'yan', conversationId: 'c1', id: 'orphan', now: 2, bubbleShown: true,
    privacyIntent: 'L3_intimate', intentSource: 'direct'})
  let store = setPending(setPending({}, valid), orphan)
  savePendingSends(storage, store)
  let jobs = enqueueCircleJob([], {id: 'g-valid', userMessageId: 'g-valid', targetIds: ['yan'], createdAt: 1})
  jobs = enqueueCircleJob(jobs, {id: 'g-orphan', userMessageId: 'g-orphan', targetIds: ['yan'], createdAt: 2})
  saveCircleQueue(storage, groupKey, jobs)
  return {valid, orphan}
}

test('3 瘦备份 replace：回滚的待发清理、真实气泡隔离待审，恢复后不自动发', async () => {
  const storage = new Storage()
  const {valid} = seedQueues(storage)
  const restoredConvs = convs('yan', [bubble(valid)])
  const groupRows = JSON.stringify([{id: 'g-valid', at: '2026-12-30T00:00:00.000Z',
    authorId: null, authorName: '用户', text: '群里备份前的话'}])
  await executeBackupRestore({
    storage, slim: true, mode: 'replace', restoreScope: 'full',
    local: {'ai-home.conversations': restoredConvs, [groupChatKey]: groupRows},
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  const queue = pendingQueue(loadPendingSends(storage), 'yan', 'c1')
  assert.deepEqual(queue.map(i => i.id), ['valid'], '回滚孤儿清理，不无条件全清')
  assert.equal(queue[0].status, 'needs_review', '真实待发隔离待审，不自动发')
  const jobs = loadCircleQueue(storage, groupKey)
  assert.deepEqual(jobs.map(j => j.id), ['g-valid'], '群孤儿清理')
  assert.equal(jobs[0].status, 'needs_review', '群真实待发隔离待审')
})

test('3 瘦备份 merge：本机待发保留但转待审，不自动发', async () => {
  const storage = new Storage()
  const {valid, orphan} = seedQueues(storage)
  storage.setItem('ai-home.conversations', convs('yan', [bubble(valid), bubble(orphan)]))
  await executeBackupRestore({
    storage, slim: true, mode: 'merge', restoreScope: 'partial',
    local: {'ai-home.conversations': convs('yan', [bubble(valid)]),
      [groupChatKey]: JSON.stringify([{id: 'g-valid', at: '2026-12-30T00:00:00.000Z',
        authorId: null, authorName: '用户', text: '群里的话'},
        {id: 'g-orphan', at: '2026-12-31T00:00:00.000Z',
          authorId: null, authorName: '用户', text: '群里备份后的话'}])},
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  const queue = pendingQueue(loadPendingSends(storage), 'yan', 'c1')
  assert.deepEqual(queue.map(i => i.id), ['valid', 'orphan'], 'merge 不丢本机待发')
  assert.ok(queue.every(i => i.status === 'needs_review'), '恢复后不自动发未确认')
  assert.equal(queue[1].privacyIntent, 'L3_intimate', '私密意图随隔离保留')
  const jobs = loadCircleQueue(storage, groupKey)
  assert.equal(jobs.length, 2)
  assert.ok(jobs.every(j => j.status === 'needs_review'))
})

test('3 恢复范围外不动队列：只恢复记忆时待发原样 pending', async () => {
  const storage = new Storage()
  seedQueues(storage)
  await executeBackupRestore({
    storage, slim: true, mode: 'merge', restoreScope: 'partial',
    local: {'ai-home.memoryCore.yan': '{"records":[]}'},
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  const queue = pendingQueue(loadPendingSends(storage), 'yan', 'c1')
  assert.ok(queue.every(i => i.status === 'pending'), '记忆恢复不碰聊天队列')
  assert.ok(loadCircleQueue(storage, groupKey).every(j => j.status === 'pending'))
})

test('3 按助手恢复只动该助手队列，另一位原样', async () => {
  const A = 'assistant-aaaa', B = 'assistant-bbbb'
  const storage = new Storage()
  const aValid = makePending('A 备份里的话', [], {assistantId: A, conversationId: 'c1', id: 'a-valid', now: 1, bubbleShown: true})
  const aOrphan = makePending('A 回滚的话', [], {assistantId: A, conversationId: 'c1', id: 'a-orphan', now: 2, bubbleShown: true})
  const bItem = makePending('B 的待发别动', [], {assistantId: B, conversationId: 'c9', id: 'b1', now: 3, bubbleShown: true})
  savePendingSends(storage, setPending(setPending(setPending({}, aValid), aOrphan), bItem))
  storage.setItem('ai-home.conversations', JSON.stringify({
    [A]: [{id: 'c1', title: 't', messages: [bubble(aValid), bubble(aOrphan)]}],
    [B]: [{id: 'c9', title: 't', messages: [bubble(bItem)]}],
  }))
  await executeBackupRestore({
    storage, mode: 'merge', restoreScope: 'partial', chatAssistant: A,
    local: {
      'ai-home.conversations': convs(A, [bubble(aValid)]),
      'ai-home.messages': JSON.stringify({[A]: [bubble(aValid)]}),
      'ai-home.activeConversationIds': JSON.stringify({[A]: 'c1'}),
    },
    applyIndexed: async () => async () => {}, syncServer: async () => {},
  })
  clearRestoreCommittedForTests()
  const loaded = loadPendingSends(storage)
  assert.deepEqual(pendingQueue(loaded, A, 'c1').map(i => [i.id, i.status]),
    [['a-valid', 'needs_review']], 'A 回滚孤儿清理、真实待审')
  assert.deepEqual(pendingQueue(loaded, B, 'c9').map(i => [i.id, i.status]),
    [['b1', 'pending']], 'B 不在恢复范围，原样不动')
})

test('3 恢复失败回滚：队列回到恢复前原样，不半隔离', async () => {
  const storage = new Storage()
  const {valid} = seedQueues(storage)
  await assert.rejects(executeBackupRestore({
    storage, slim: true, mode: 'replace', restoreScope: 'full',
    local: {'ai-home.conversations': convs('yan', [bubble(valid)]),
      [groupChatKey]: '[]'},
    applyIndexed: async () => async () => {},
    syncServer: async () => { throw new Error('offline') },
  }), /offline/)
  clearRestoreCommittedForTests()
  const queue = pendingQueue(loadPendingSends(storage), 'yan', 'c1')
  assert.deepEqual(queue.map(i => [i.id, i.status]),
    [['valid', 'pending'], ['orphan', 'pending']], '回滚完整，队列原样')
  assert.ok(loadCircleQueue(storage, groupKey).every(j => j.status === 'pending'))
})

test('3 衍生：群空历史真水合才裁决孤儿，孤儿不堵自主，群页未打开队列也跑', () => {
  // 纯层：空历史（真空）孤儿任务裁决掉，不永久挂着
  const jobs = enqueueCircleJob([], {id: 'g1', userMessageId: 'gone', targetIds: ['yan'], createdAt: 1})
  assert.deepEqual(recoverCircleQueue(jobs, []).jobs, [])
  const circle = src('CompanionCircle.tsx')
  assert.doesNotMatch(circle, /if\(queueRef\.current\.length&&!history\.length\)return/,
    '空历史不再提前退出，改按真实水合裁决')
  assert.match(circle, /groupChatHydrated|warmupLargeChats/)
  const app = src('App.tsx')
  // 自主扫描按真实会话/群消息校验，孤儿 pending 不堵自主
  assert.match(app, /userChattingNow[\s\S]{0,1600}readCircleRows/)
  const layout = src('AppLayout.tsx')
  assert.doesNotMatch(layout, /\{view==='circle-chat'&&<CompanionCircle/,
    '群聊队列常驻挂载，不打开群页也恢复/运行')
  assert.match(layout, /<CompanionCircle key=\{circleKey\}/)
  assert.match(circle, /if\(!chatOpen\)return null|chatOpen\?/, '未打开时不渲染群页 DOM')
})
