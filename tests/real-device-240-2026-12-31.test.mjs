import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  makePending, setPending, markNeedsReview, clearAcceptedPending,
  reconcilePendingAfterRestore, settlePendingBatch, takePendingBatch,
} from '../src/pendingSend.mjs'
import { recoverCircleQueue, reconcileCircleQueueAfterRestore } from '../src/circleQueue.mjs'
import { collapseMessageVersions } from '../src/messageVersions.mjs'

const A = { assistantId: 'a', conversationId: 'c1' }
const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')

// 截图场景：连发「好像真的不卡了」「装了新包」，助手已回复，
// 两条气泡下仍挂「等待确认」。存量对账必须把整批清掉。
test('240 等待确认：连发两条已回复，存量整批对账清掉不留假标签', () => {
  const one = makePending('好像真的不卡了', [], { ...A, id: 'p1', now: 1, bubbleShown: true })
  const two = makePending('装了新包', [], { ...A, id: 'p2', now: 2, bubbleShown: true })
  const waiting = markNeedsReview(setPending(setPending({}, one), two), 'a', 'c1')
  const convs = { a: [{ id: 'c1', messages: [
    { id: 'pending-user-p1', role: 'user', content: '好像真的不卡了' },
    { id: 'pending-user-p2', role: 'user', content: '装了新包' },
    { id: 'r1', role: 'assistant', content: '那就好，慢慢用。' },
  ] }] }
  assert.deepEqual(clearAcceptedPending(waiting, convs), {})
  // 恢复对账同口径：已回复的不隔离成等待确认
  const restored = reconcilePendingAfterRestore(waiting, { conversations: convs })
  assert.deepEqual(restored.store, {})
  assert.equal(restored.dropped, 2)
})

test('240 等待确认：真失败不误清（失败占位/半截/后面隔着新话）', () => {
  const item = makePending('在吗', [], { ...A, id: 'p1', now: 1, bubbleShown: true })
  const waiting = markNeedsReview(setPending({}, item), 'a', 'c1')
  const bubble = { id: 'pending-user-p1', role: 'user', content: '在吗' }
  // 还没回复
  assert.equal(clearAcceptedPending(waiting, { a: [{ id: 'c1', messages: [bubble] }] }), waiting)
  // 失败占位不是真回复
  assert.equal(clearAcceptedPending(waiting, { a: [{ id: 'c1', messages: [bubble,
    { id: 'r1', role: 'assistant', content: '（回复未完成，可点继续生成或重新生成。）' }] }] }), waiting)
  // 半截 incomplete 不是真回复
  assert.equal(clearAcceptedPending(waiting, { a: [{ id: 'c1', messages: [bubble,
    { id: 'r1', role: 'assistant', content: '说了一半', incomplete: true }] }] }), waiting)
  // 工作流细线条不是对这批的回复，后面隔着用户新话的回复也不能算接住这批
  assert.equal(clearAcceptedPending(waiting, { a: [{ id: 'c1', messages: [bubble,
    { id: 'w1', role: 'assistant', content: '工作流汇报', taskRunId: 'wf1', nonFactual: true },
    { id: 'u2', role: 'user', content: '新的一句' },
    { id: 'r2', role: 'assistant', content: '回新的一句' }] }] }), waiting)
})

test('240 连续发送正常路径：整批接住回复完成队列清空，后面新连发只标已排队', () => {
  const one = makePending('好像真的不卡了', [], { ...A, id: 'p1', now: 1, bubbleShown: true })
  const two = makePending('装了新包', [], { ...A, id: 'p2', now: 2, bubbleShown: true })
  let store = setPending(setPending({}, one), two)
  const batch = takePendingBatch(store, 'a', 'c1')
  assert.deepEqual(batch.map(i => i.id), ['p1', 'p2'])
  store = settlePendingBatch(store, 'a', 'c1', batch.map(i => i.id), true)
  assert.deepEqual(store, {})
  // 队头等待确认时，后面新连发的 pending 不许被传染成等待确认标签
  assert.doesNotMatch(src('AppLayout.tsx'), /queue\.slice\(0,index\+1\)\.some\(row=>row\.status==='needs_review'\)/)
})

test('240 群聊等待确认：已回复的存量任务对账清掉，真失败保留', () => {
  const job = { id: 'j1', userMessageId: 'u1', targetIds: ['m1'], status: 'needs_review', createdAt: 1 }
  const answered = [
    { id: 'u1', authorId: null, text: '好像真的不卡了' },
    { id: 'u2', authorId: null, text: '装了新包' },
    { id: 'r1', authorId: 'm1', text: '接住了' },
  ]
  const job2 = { id: 'j2', userMessageId: 'u2', targetIds: ['m1'], status: 'needs_review', createdAt: 2 }
  assert.deepEqual(recoverCircleQueue([job, job2], answered).jobs, [])
  assert.deepEqual(reconcileCircleQueueAfterRestore([job, job2], answered).jobs, [])
  const failed = [
    { id: 'u1', authorId: null, text: '在吗' },
    { id: 'r1', authorId: 'm1', text: '说了一半', incomplete: true },
  ]
  assert.equal(recoverCircleQueue([job], failed).jobs.length, 1)
  assert.equal(recoverCircleQueue([job], failed).jobs[0].status, 'needs_review')
})

test('240 重生成覆盖：存量分支取当前版正文，版本字段删净', () => {
  const stock = { id: 'm1', role: 'assistant', content: '第二版正文', versionIndex: 1,
    versions: [{ content: '第一版' }, { content: '第二版正文', reasoning: '想了想' }] }
  const collapsed = collapseMessageVersions(stock)
  assert.equal(collapsed.content, '第二版正文')
  assert.equal(collapsed.versions, undefined)
  assert.equal(collapsed.versionIndex, undefined)
  // 顶层正文缺失时从当前版快照补回，不丢正文
  const hollow = { id: 'm2', role: 'assistant', content: '', versionIndex: 0,
    versions: [{ content: '只在快照里的正文', attachments: [{ name: 'a.png', type: 'image/png' }] }] }
  const filled = collapseMessageVersions(hollow)
  assert.equal(filled.content, '只在快照里的正文')
  assert.equal(filled.attachments[0].name, 'a.png')
  // 群聊 text 字段同口径
  const group = { id: 'g1', authorId: 'm1', text: '群里第二版', versionIndex: 1,
    versions: [{ text: '群里第一版' }, { text: '群里第二版' }] }
  assert.equal(collapseMessageVersions(group).text, '群里第二版')
  // 无版本原样返回同一引用（不触发无谓重渲染/落盘）
  const plain = { id: 'm3', content: '普通' }
  assert.equal(collapseMessageVersions(plain), plain)
})

test('240 重生成覆盖：1/2 切换 UI 与版本 API 全删，入口保留', () => {
  for (const name of ['App.tsx', 'AppLayout.tsx', 'ChatMessageList.tsx', 'CompanionCircle.tsx',
    'ChatMessageList.css', 'CompanionCircle.css']) {
    assert.doesNotMatch(src(name), /qj-version-row|switchVersion|上一版|下一版|withNewMessageVersion|commitMessageVersion|ensureMessageVersions|switchMessageVersion|messageVersionCount|messageVersionIndex/, name)
  }
  // 重生成入口每条助手回复都有（239 口径不回退）
  assert.match(src('ChatMessageList.tsx'), /id:'regenerate'/)
  assert.match(src('CompanionCircle.tsx'), /id:'regenerate'/)
})

test('240 气泡菜单：图标缩小、菜单收紧，私聊群聊同口径走 IconImage', () => {
  const css = src('MessageBubbleMenu.css')
  const width = Number(css.match(/inline-size:min\((\d+)px/)?.[1])
  assert.ok(width && width <= 224, '菜单宽度收紧: ' + width)
  assert.match(css, /grid-template-columns:repeat\(4,minmax\(50px,1fr\)\)/)
  for (const name of ['ChatMessageList.tsx', 'CompanionCircle.tsx']) {
    const menu = src(name).slice(src(name).indexOf("id:'quote'"))
    assert.doesNotMatch(menu.slice(0, 2600), /size=\{20\}/, name + ' 菜单图标不再 20')
    assert.match(menu.slice(0, 2600), /size=\{16\}/, name + ' 菜单图标 16')
  }
  // 菜单项齐全：引用/收藏/复制/编辑/多选/删除/重新生成
  for (const name of ['ChatMessageList.tsx', 'CompanionCircle.tsx']) {
    for (const label of ['引用', '收藏', '复制', '编辑', '多选', '删除', '重生成'])
      assert.match(src(name), new RegExp("label:'" + label + "'"), name + ' ' + label)
  }
})

test('240 卡死/白屏防线：整批无进展不零间隔重排，崩溃进诊断', () => {
  const app = src('App.tsx')
  // flush 收尾只在真有进展（整批结算成功）时才立刻接下一批，
  // noop 恢复排队不许 0ms 自激重排占死主线程
  assert.match(app, /batchSettledOk = outcome === 'ok'/)
  assert.doesNotMatch(app, /if \(takePendingBatch\(pendingSendsRef\.current, assistantId, conversationId\)\.length\n\s+&& !sendingRef\.current\[key\]\) schedulePendingFlush\(assistantId, conversationId, 0\)/)
  // 渲染崩溃与全局错误都进应用报错记录（设置→诊断），不一闪而过
  assert.match(src('StartupErrorBoundary.tsx'), /recordCrash/)
  assert.match(src('main.tsx'), /unhandledrejection/)
  // 搜索：开页清旧关键词、只随关键词搜、worker 常驻增量、冷包只留真命中
  const layout = src('AppLayout.tsx')
  assert.match(layout, /if\(searchOpen\)\{setSearchQuery\(''\)/)
  assert.doesNotMatch(layout, /\[searchOpen,searchQuery,data\.conversations/)
  assert.match(src('historyWorkerClient.mjs'), /USER_SEARCH_SCOPE/)
  assert.doesNotMatch(src('historyWorkerClient.mjs'), /return transient\(conversations,\{op:'ui-search'/)
  assert.match(src('chatChunkStorage.mjs'), /literalTerms/)
})

test('240 搜索大库：冷包常用词只留真命中行，不整库攒进内存', async () => {
  await import('fake-indexeddb/auto')
  const { createChatChunkStorage, CHAT_HOT_DAYS } = await import('../src/chatChunkStorage.mjs')
  const db = await new Promise((resolve, reject) => {
    const q = indexedDB.open('real-device-240-search', 1)
    q.onupgradeneeded = () => q.result.createObjectStore('snapshots')
    q.onsuccess = () => resolve(q.result); q.onerror = () => reject(q.error)
  })
  const store = createChatChunkStorage(async () => db)
  const now = Date.parse('2026-12-31T08:00:00Z')
  const cutoff = now - CHAT_HOT_DAYS * 86400000
  // 2000 条冷行全是常用词「聊天」，只有 3 条带目标词：旧实现候选段
  // 全命中时把 2000 行整份返回再克隆进 worker。
  const cold = Array.from({ length: 2000 }, (_, i) => ({
    id: 'old' + i, at: new Date(cutoff - 200000 + i * 100).toISOString(),
    role: i % 2 ? 'assistant' : 'user',
    content: i % 700 === 0 ? '聊天里提过紫藤花架' : '日常聊天内容第' + i + '句',
  }))
  const hot = [{ id: 'new', at: new Date(now).toISOString(), role: 'user', content: '新话' }]
  const row = (generation, messages) => ({ version: 2, generation,
    conversations: { a: [{ id: 'c', title: '会话', messages }] }, activeConversationIds: { a: 'c' } })
  const first = row(1, [...cold, ...hot])
  await store.write('current', first)
  await store.write('previous', row(2, [...cold, ...hot]), 'current', first, { freeze: true, now })
  assert.equal(store.coldCount('previous', 'a', 'c'), 2000)
  const found = await store.candidates('previous', { owners: ['a'], substringQuery: '紫藤花架' })
  const rows = found.flatMap(c => c.messages)
  assert.equal(rows.length, 3)
  assert.ok(rows.every(m => m.content.includes('紫藤花架')))
})

test('240 备份 .nomedia：不带 MIME 落盘、验真名、改名回正', () => {
  const java = readFileSync(new URL('../android/app/src/main/java/com/sulzhu/aihome/SystemBridge.java', import.meta.url), 'utf8')
  const ensure = java.slice(java.indexOf('public String ensurePoolNomedia'), java.indexOf('public String savePoolBegin'))
  assert.doesNotMatch(ensure, /values\.put\(MediaStore\.MediaColumns\.MIME_TYPE/)
  assert.match(ensure, /DISPLAY_NAME, "\.nomedia"/)
  assert.match(ensure, /系统改名为/)
  assert.match(ensure, /createNewFile/)
})

test('240 旧画像散键：容器/键值形状抢救迁移，诊断同问题只报一次', async () => {
  const { traitsFromLegacyProfile } = await import('../src/memoryCore.mjs')
  assert.deepEqual(
    traitsFromLegacyProfile({ items: [{ text: '喜欢紫藤' }] }).map(r => r.text), ['喜欢紫藤'])
  assert.deepEqual(
    traitsFromLegacyProfile({ 喜好: '紫藤花', 性格: ['安静'], updatedAt: 123 }).map(r => r.text),
    ['喜好：紫藤花', '性格：安静'])
  assert.deepEqual(
    traitsFromLegacyProfile({ profile: { 备注: '夜里精神' } }).map(r => r.text || r.备注), ['夜里精神'])
  const store = src('memoryCoreStore.mjs')
  assert.match(store, /noteLegacyProblemsOnce/)
  assert.match(store, /PROBLEMS_NOTED_KEY/)
})

test('夜梦开场不模板：提示词自然起笔，固定开场剥掉', async () => {
  const { buildDreamMessages, parseDreamReply } = await import('../src/nightDream.mjs')
  const messages = buildDreamMessages({ name: '晏未晞', material: [], day: '2026-12-31' })
  assert.match(messages[0].content, /开头直接进梦里/)
  assert.match(messages[0].content, /不要用「我梦见」/)
  const reply = parseDreamReply(JSON.stringify({
    title: '紫藤', monologue: '我梦见，梦见了紫藤花架下有人在煮茶，水汽漫过台阶。',
    summary: '我梦见，梦见了紫藤花架下煮茶。',
  }))
  assert.equal(reply.monologue, '紫藤花架下有人在煮茶，水汽漫过台阶。')
  assert.equal(reply.summary, '紫藤花架下煮茶。')
  const natural = parseDreamReply(JSON.stringify({
    title: '', monologue: '台阶上全是水，我光着脚往上走，茶香从门缝里飘出来。', summary: '',
  }))
  assert.match(natural.monologue, /^台阶上全是水/)
})

test('发送后合并展示：>3张同批叠卡展开，开关真生效，存量不合并', () => {
  const prefs = src('chatDisplayPrefs.mjs')
  assert.match(prefs, /mergeSentImages: true/)
  assert.match(src('ChatDisplay.tsx'), /label="发送后合并展示"/)
  const stack = src('MergedImages.tsx')
  assert.match(stack, /aria-label=\{'展开 '\+count\+' 张图片'\}/)
  assert.match(stack, /\{count\}张/)
  assert.match(stack, /收起/)
  // 只认同批标记：私聊群聊都要求 imageBatchId 且 >3
  assert.match(src('ChatMessageList.tsx'), /display\.mergeSentImages && m\.imageBatchId/)
  assert.match(src('ChatMessageList.tsx'), /mergedPhotos\.length > 3/)
  assert.match(src('CompanionCircle.tsx'), /mergeSentImages&&row\.imageBatchId&&photos\.length>3/)
  // 发送时打标记
  assert.match(src('App.tsx'), /imageBatchId:crypto\.randomUUID\(\)/)
  assert.match(src('CompanionCircle.tsx'), /imageBatchId:id\(\)/)
  // 大图左右滑
  assert.match(src('ChatPhotoViewer.tsx'), /moveGallery/)
  assert.match(src('ChatPhotoViewer.tsx'), /onTouchEnd/)
})

test('图片查看底部按钮收紧不重叠，提示在顶部', () => {
  const css = src('ChatPhotoViewer.css')
  assert.match(css, /qj-chat-photo-actions>button\{[^}]*padding:5px 12px/)
  assert.match(css, /qj-chat-photo-count\{[^}]*inset-block-start/)
  assert.match(src('AppLayoutLayers.css'), /qj-chat-album-toast[\s\S]*?inset-block-start/)
  assert.match(src('AppLayout.tsx'), /存入私人相册',icon:<IconPhoto/)
  assert.match(src('CompanionCircle.tsx'), /保存到手机相册',icon:<IconPhoto/)
})

test('慢听觉入队时，后来的文字回复不能误对账清掉语音，真正接住才清',()=>{
 const voice=makePending('识别语音',[],{...A,id:'voice',now:1,bubbleShown:true})
 const text=makePending('文字',[],{...A,id:'text',now:2,bubbleShown:true})
 const store=setPending(setPending({},voice),text)
 const rows=[
  {id:'pending-user-voice',role:'user',content:'识别语音'},
  {id:'pending-user-text',role:'user',content:'文字'},
  {id:'r-text',role:'assistant',content:'回复文字',replyToUserIds:['pending-user-text']},
 ]
 const left=clearAcceptedPending(store,{a:[{id:'c1',messages:rows}]})
 assert.deepEqual(takePendingBatch(left,'a','c1').map(x=>x.id),['voice'])
 const draft={id:'r-voice',role:'assistant',content:'正在流式生成',replyToUserIds:['pending-user-voice'],incomplete:true}
 assert.equal(clearAcceptedPending(left,{a:[{id:'c1',messages:[...rows,draft]}]}),left)
 assert.deepEqual(clearAcceptedPending(left,{a:[{id:'c1',messages:[...rows,{...draft,incomplete:false}]}]}),{})
})
