// 书房 + 共读小屋：隔离/分享/防剧透/导入/落盘体系。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import {
  STUDY_KEY, decodeTextBytes, makeBook, normalizeStudyState, parseEpub,
  runStudyTool, splitTextToChapters, studyToolSchemas, visibleAnnotations, visibleReviews,
} from '../src/studyRoom.mjs'
import { isHeavyLocalKey } from '../src/idbStateStore.mjs'
import { isWholeBackupKey } from '../src/backups.mjs'
import { categoryOfLocalKey, splitFullPayload } from '../src/backupPlan.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'
import { createChatToolMountPlan } from '../src/chatToolMountPlan.mjs'

const A = { id: 'assistant-yanweixi', name: '晏未晞' }
const B = { id: 'assistant-yanshuo', name: '言朔' }
const ASSISTANTS = [A, B]
function harness() {
  let raw = null
  return {
    raw: () => raw,
    run: (who, name, args) => runStudyTool(name, args, {
      assistantId: who, assistants: ASSISTANTS,
      load: () => raw,
      save: async text => { raw = text },
    }),
    seed: text => { raw = text },
  }
}
const chapterText = (label, n = 3) =>
  Array.from({ length: n }, (_, i) =>
    '第' + (i + 1) + '章 ' + label + (i + 1) + '\n' + ('这一章的内容。'.repeat(40))).join('\n\n')

test('书房隔离：未分享的单件对方列不到也读不到', async () => {
  const h = harness()
  const created = await h.run(A.id, 'study_room', {
    operation: 'create', kind: 'diary', title: '只给自己看的日记', body: '秘密内容',
  })
  assert.equal(created.ok, true)
  const id = created.item.id
  const mine = await h.run(A.id, 'study_room', { operation: 'list' })
  assert.equal(mine.items.length, 1)
  const theirs = await h.run(B.id, 'study_room', { operation: 'list' })
  assert.equal(theirs.items.length, 0)
  assert.equal(theirs.sharedWithMe.length, 0)
  await assert.rejects(h.run(B.id, 'study_room', { operation: 'read', id }), /找不到/)
  await assert.rejects(
    h.run(B.id, 'study_room', { operation: 'update', id, title: '改掉' }), /找不到/)
  await assert.rejects(
    h.run(B.id, 'study_room', { operation: 'delete', id }), /找不到/)
})

test('单件分享：分享给对方后可读（只读），取消后立刻读不到；分享给顾惟不漏给对方', async () => {
  const h = harness()
  const one = await h.run(A.id, 'study_room', {
    operation: 'create', kind: 'work', title: '写给他的诗', body: '诗正文',
  })
  const two = await h.run(A.id, 'study_room', {
    operation: 'create', kind: 'wish', title: '只告诉顾惟的愿望', body: '愿望正文',
  })
  await h.run(A.id, 'study_room', { operation: 'share', id: one.item.id, shareTo: 'peer' })
  await h.run(A.id, 'study_room', { operation: 'share', id: two.item.id, shareTo: 'user' })
  const theirs = await h.run(B.id, 'study_room', { operation: 'list' })
  assert.equal(theirs.sharedWithMe.length, 1)
  assert.equal(theirs.sharedWithMe[0].title, '写给他的诗')
  const read = await h.run(B.id, 'study_room', { operation: 'read', id: one.item.id })
  assert.equal(read.item.body, '诗正文')
  assert.equal(read.readOnly, true)
  // 分享给顾惟的那件对方仍然读不到。
  await assert.rejects(h.run(B.id, 'study_room', { operation: 'read', id: two.item.id }), /找不到/)
  // 对方不能改分享给自己的单件。
  await assert.rejects(
    h.run(B.id, 'study_room', { operation: 'update', id: one.item.id, body: '篡改' }), /找不到/)
  await h.run(A.id, 'study_room', { operation: 'unshare', id: one.item.id, shareTo: 'peer' })
  await assert.rejects(h.run(B.id, 'study_room', { operation: 'read', id: one.item.id }), /找不到/)
  // 不能分享给自己/不存在的人。
  await assert.rejects(
    h.run(A.id, 'study_room', { operation: 'share', id: one.item.id, shareTo: A.name }), /只能是/)
})

test('书房文件夹：建/放/删文件夹不删单件', async () => {
  const h = harness()
  const folder = await h.run(A.id, 'study_room', { operation: 'folder_create', name: '未完成' })
  const item = await h.run(A.id, 'study_room', {
    operation: 'create', kind: 'draft', title: '草稿一', body: 'x', folderId: folder.folder.id,
  })
  assert.equal(item.item.folderId, folder.folder.id)
  await h.run(A.id, 'study_room', { operation: 'folder_delete', id: folder.folder.id })
  const list = await h.run(A.id, 'study_room', { operation: 'list' })
  assert.equal(list.folders.length, 0)
  assert.equal(list.items[0].folderId, null)
})

test('共读：上架分章、各自进度独立、按章读推进自己进度', async () => {
  const h = harness()
  const shelved = await h.run(A.id, 'coread_shelf', {
    operation: 'shelve', title: '测试之书', author: '某人', text: chapterText('章'),
  })
  const bookId = shelved.book.id
  assert.equal(shelved.book.chapters, 3)
  const read1 = await h.run(A.id, 'coread_read', { bookId, chapterIndex: 0, limit: 1000 })
  assert.match(read1.text, /这一章的内容/)
  assert.equal(read1.chapterIndex, 0)
  // 言朔进度不受影响，续读从第 0 章开始。
  const progressB = await h.run(B.id, 'coread_progress', { operation: 'get', bookId })
  assert.equal(progressB.mine.chapterIndex, 0)
  assert.equal(progressB.mine.updatedAt, null)
  const readB = await h.run(B.id, 'coread_read', { bookId })
  assert.equal(readB.chapterIndex, 0)
  // 晏未晞读到第 3 章并读完。
  await h.run(A.id, 'coread_read', { bookId, chapterIndex: 2, limit: 8000 })
  const progressA = await h.run(A.id, 'coread_progress', { operation: 'get', bookId })
  assert.equal(progressA.mine.chapterIndex, 2)
  assert.ok(progressA.mine.finishedAt)
})

test('防剧透：未读到位置的公开批注遮蔽、私密批注不露、回复随父遮蔽、读完/展开可见', async () => {
  const h = harness()
  const shelved = await h.run(A.id, 'coread_shelf', {
    operation: 'shelve', title: '悬疑书', text: chapterText('谜', 4),
  })
  const bookId = shelved.book.id
  // 晏未晞读完，在第 4 章写公开批注（剧透）+ 私密批注。
  await h.run(A.id, 'coread_progress', { operation: 'finish', bookId })
  const spoiler = await h.run(A.id, 'coread_annotate', {
    operation: 'add', bookId, chapterIndex: 3, offset: 10,
    quote: '凶手揭晓处', text: '凶手就是管家', visibility: 'public',
  })
  await h.run(A.id, 'coread_annotate', {
    operation: 'add', bookId, chapterIndex: 3, text: '只给自己看的想法', visibility: 'private',
  })
  // 言朔只读到第 1 章：公开批注遮蔽（无正文无引文），私密批注完全不出现。
  await h.run(B.id, 'coread_progress', { operation: 'set', bookId, chapterIndex: 0, offset: 0 })
  const seenByB = await h.run(B.id, 'coread_annotate', { operation: 'list', bookId })
  assert.equal(seenByB.annotations.length, 1)
  assert.equal(seenByB.annotations[0].masked, true)
  assert.equal(seenByB.annotations[0].text, undefined)
  assert.equal(seenByB.annotations[0].quote, undefined)
  // 言朔回复被遮蔽的批注后，顾惟（没读）看回复同样遮蔽。
  await h.run(B.id, 'coread_annotate', {
    operation: 'reply', bookId, id: spoiler.annotation.id, text: '我还没读到，你别剧透',
  })
  const { state } = normalizeStudyState(h.raw())
  const seenByUser = visibleAnnotations(state, bookId, 'user')
  assert.equal(seenByUser.length, 2)
  assert.ok(seenByUser.every(row => row.masked))
  // 明确展开才可见；私密批注展开也不给别人。
  const revealed = await h.run(B.id, 'coread_annotate', { operation: 'list', bookId, reveal: true })
  assert.equal(revealed.annotations.length, 2)
  assert.match(revealed.annotations[0].text, /凶手/)
  assert.ok(!JSON.stringify(revealed).includes('只给自己看'))
  // 作者自己全可见（含私密）。
  const seenByA = await h.run(A.id, 'coread_annotate', { operation: 'list', bookId })
  assert.equal(seenByA.annotations.length, 3)
  assert.ok(seenByA.annotations.every(row => !row.masked))
  // 言朔读完后不再遮蔽。
  await h.run(B.id, 'coread_progress', { operation: 'finish', bookId })
  const afterFinish = await h.run(B.id, 'coread_annotate', { operation: 'list', bookId })
  assert.ok(afterFinish.annotations.every(row => !row.masked))
  // 只能删自己的批注。
  await assert.rejects(
    h.run(B.id, 'coread_annotate', { operation: 'delete', id: spoiler.annotation.id }), /自己的/)
})

test('书评/笔记：写、列、只能删自己的', async () => {
  const h = harness()
  const shelved = await h.run(A.id, 'coread_shelf', {
    operation: 'shelve', title: '散文集', text: chapterText('篇', 2),
  })
  const bookId = shelved.book.id
  const review = await h.run(A.id, 'coread_review', {
    operation: 'add', bookId, kind: 'review', title: '读后', text: '很好',
  })
  await h.run(B.id, 'coread_review', { operation: 'add', bookId, kind: 'note', text: '记一笔' })
  const list = await h.run(B.id, 'coread_review', { operation: 'list', bookId })
  assert.equal(list.reviews.length, 2)
  await assert.rejects(
    h.run(B.id, 'coread_review', { operation: 'delete', id: review.review.id }), /自己的/)
})

test('导入分章：章节标题切分、无标题按段落切块、超长章再切', () => {
  const byHeading = splitTextToChapters(chapterText('回', 5), '书')
  assert.equal(byHeading.length, 5)
  assert.match(byHeading[0].title, /第1章/)
  const noHeading = splitTextToChapters('段落内容。'.repeat(50) + '\n\n' + '更多内容。'.repeat(3000), '书')
  assert.ok(noHeading.length >= 2)
  assert.ok(noHeading.every(ch => ch.text.length <= 30000))
  const markdown = splitTextToChapters('# 第一节\n' + '甲'.repeat(300) + '\n\n# 第二节\n' + '乙'.repeat(300), '书')
  assert.equal(markdown.length, 2)
  assert.equal(markdown[0].title, '第一节')
  assert.deepEqual(splitTextToChapters('   ', '书'), [])
})

test('txt 解码：UTF-8 BOM / UTF-16 / GB18030 回退', () => {
  const utf8 = new TextEncoder().encode('你好书房')
  assert.equal(decodeTextBytes(new Uint8Array([0xef, 0xbb, 0xbf, ...utf8])), '你好书房')
  const utf16 = new Uint8Array([0xff, 0xfe, 0x60, 0x4f, 0x7d, 0x59]) // 你好 LE
  assert.equal(decodeTextBytes(utf16), '你好')
  const gb = new Uint8Array([0xc4, 0xe3, 0xba, 0xc3]) // 你好 GBK
  assert.equal(decodeTextBytes(gb), '你好')
})

// 最小 epub 构造（store 方式 zip），验证 container→opf→spine 解析。
function makeZip(files) {
  const encoder = new TextEncoder()
  const chunks = []
  const central = []
  let offset = 0
  const u16 = n => new Uint8Array([n & 255, (n >> 8) & 255])
  const u32 = n => new Uint8Array([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255])
  for (const [name, text] of Object.entries(files)) {
    const nameBytes = encoder.encode(name)
    const data = encoder.encode(text)
    const local = [u32(0x04034b50), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(data.length), u32(data.length), u16(nameBytes.length), u16(0), nameBytes, data]
    const localSize = local.reduce((sum, part) => sum + part.length, 0)
    chunks.push(...local)
    central.push(u32(0x02014b50), u16(20), u16(20), u16(0), u16(0), u16(0), u16(0),
      u32(0), u32(data.length), u32(data.length), u16(nameBytes.length), u16(0), u16(0),
      u16(0), u16(0), u32(0), u32(offset), nameBytes)
    offset += localSize
  }
  const centralSize = central.reduce((sum, part) => sum + part.length, 0)
  const end = [u32(0x06054b50), u16(0), u16(0), u16(Object.keys(files).length),
    u16(Object.keys(files).length), u32(centralSize), u32(offset), u16(0)]
  const all = [...chunks, ...central, ...end]
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of all) { out.set(part, at); at += part.length }
  return out
}

test('epub 解析：元数据、spine 顺序、XHTML 转文本', async () => {
  const epub = makeZip({
    'mimetype': 'application/epub+zip',
    'META-INF/container.xml': '<?xml version="1.0"?><container><rootfiles>' +
      '<rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>' +
      '</rootfiles></container>',
    'OEBPS/content.opf': '<?xml version="1.0"?><package><metadata>' +
      '<dc:title>夜航船</dc:title><dc:creator>张岱</dc:creator></metadata>' +
      '<manifest><item id="c2" href="ch2.xhtml" media-type="application/xhtml+xml"/>' +
      '<item id="c1" href="ch1.xhtml" media-type="application/xhtml+xml"/></manifest>' +
      '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>',
    'OEBPS/ch1.xhtml': '<html><head><title>第一章</title></head><body>' +
      '<h1>第一章 起航</h1><p>夜里 &amp; 风大。</p><script>alert(1)</script></body></html>',
    'OEBPS/ch2.xhtml': '<html><body><h1>第二章 靠岸</h1><p>天亮了。</p></body></html>',
  })
  const parsed = await parseEpub(epub)
  assert.equal(parsed.title, '夜航船')
  assert.equal(parsed.author, '张岱')
  assert.equal(parsed.chapters.length, 2)
  assert.match(parsed.chapters[0].title, /起航/)
  assert.match(parsed.chapters[0].text, /夜里 & 风大/)
  assert.ok(!parsed.chapters[0].text.includes('alert'))
  assert.match(parsed.chapters[1].text, /天亮了/)
  await assert.rejects(parseEpub(new Uint8Array([1, 2, 3])), /ZIP/)
})

test('损坏状态拒绝读写，不拿空状态覆盖原文', async () => {
  const h = harness()
  h.seed('{这不是JSON')
  await assert.rejects(h.run(A.id, 'study_room', { operation: 'list' }), /损坏/)
  assert.equal(h.raw(), '{这不是JSON')
  h.seed(JSON.stringify({ studies: [], shelf: {} }))
  await assert.rejects(h.run(A.id, 'coread_shelf', { operation: 'list' }), /损坏/)
  assert.equal(normalizeStudyState(null).broken, false)
  assert.equal(normalizeStudyState('').broken, false)
})

test('落盘体系：重键登记、进整体备份与分类束、恢复走重键两阶段', () => {
  assert.equal(isHeavyLocalKey(STUDY_KEY), true)
  assert.equal(isWholeBackupKey(STUDY_KEY), true)
  const payload = {
    app: 'qijian', kind: 'full', version: 1, exportedAt: new Date().toISOString(),
    data: { local: { [STUDY_KEY]: '{"version":1}', 'ai-home.theme': 'x' }, server: {} },
  }
  const parts = splitFullPayload(payload)
  const category = categoryOfLocalKey(STUDY_KEY)
  assert.equal(parts[category].data.local[STUDY_KEY], '{"version":1}')
  // 恢复侧 applyIdbRestore 按 isHeavyLocalKey 分流（源码断言防回归）。
  const idbSource = readFileSync(new URL('../src/idbStateStore.mjs', import.meta.url), 'utf8')
  assert.match(idbSource, /'ai-home\.study\.v1'/)
  assert.match(idbSource, /Object\.keys\(rest\)\.filter\(isHeavyLocalKey\)/)
})

test('工具挂载与能力清单：书房/共读意图命中、清单可见', () => {
  const tools = studyToolSchemas()
  assert.equal(tools.length, 6)
  const plan = createChatToolMountPlan(tools, { text: '去你的书房写篇日记，再看看共读小屋读到哪了' })
  const names = plan.schemas(false).map(tool => tool.function.name)
  assert.ok(names.includes('study_room'))
  assert.ok(names.includes('coread_shelf') || names.includes('coread_read'))
  const lookup = createChatToolMountPlan(tools, { text: '你好' })
  const loaded = lookup.lookup('共读批注')
  assert.ok(loaded.loaded.some(row => row.name.startsWith('coread_')))
  const caps = buildCapabilities({ toolNames: tools.map(tool => tool.function.name) })
  const study = caps.categories.find(row => row.id === 'study')
  assert.ok(study)
  assert.ok(study.tools.every(tool => tool.available))
})

test('删书不连带对方：非上架者/别人已读都拦下', async () => {
  const h = harness()
  const shelved = await h.run(A.id, 'coread_shelf', {
    operation: 'shelve', title: '共读书', text: chapterText('共', 1),
  })
  const bookId = shelved.book.id
  await assert.rejects(h.run(B.id, 'coread_shelf', { operation: 'remove', id: bookId }), /不是你上架/)
  await h.run(B.id, 'coread_annotate', { operation: 'add', bookId, text: '言朔的批注' })
  await assert.rejects(h.run(A.id, 'coread_shelf', { operation: 'remove', id: bookId }), /连带删掉对方/)
  const { state } = normalizeStudyState(h.raw())
  assert.equal(state.shelf.books.length, 1)
  assert.equal(state.shelf.annotations.length, 1)
})

test('大书上限与自己下架清理自己痕迹', async () => {
  assert.throws(() => makeBook({
    title: '巨著', chapters: [{ id: 'ch-0', title: '一', text: '字'.repeat(6_000_001) }],
  }), /太大/)
  const h = harness()
  const shelved = await h.run(A.id, 'coread_shelf', {
    operation: 'shelve', title: '短命书', text: chapterText('短', 1),
  })
  const bookId = shelved.book.id
  await h.run(A.id, 'coread_annotate', { operation: 'add', bookId, text: '批注' })
  await h.run(A.id, 'coread_shelf', { operation: 'remove', id: bookId })
  const { state } = normalizeStudyState(h.raw())
  assert.equal(state.shelf.books.length, 0)
  assert.equal(state.shelf.annotations.length, 0)
  assert.equal(Object.keys(state.shelf.progress).length, 0)
})

test('共读默认续读跨章，显式重读不倒退', async () => {
  const h = harness()
  const book = (await h.run(A.id, 'coread_shelf', {operation:'shelve', title:'续读', text:chapterText('测试')})).book
  const first = await h.run(A.id, 'coread_read', {bookId:book.id})
  assert.equal(first.hasMoreInChapter, false)
  const second = await h.run(A.id, 'coread_read', {bookId:book.id})
  assert.equal(second.chapterIndex, 1)
  assert.equal(second.offset, 0)
  assert.ok(second.text.length > 0)
  const old = await h.run(A.id, 'coread_read', {bookId:book.id, chapterIndex:0, offset:0})
  assert.equal(old.chapterIndex, 0)
  const third = await h.run(A.id, 'coread_read', {bookId:book.id})
  assert.equal(third.chapterIndex, 2)
  assert.equal(third.finishedBook, true)
})

test('共读实际 JSON 容量内返回完整合法结果，转义不跳字，预算不足不推进', async () => {
  const h = harness()
  const body = '\\"\t\n😀'.repeat(1000)
  const book = makeBook({title:'转义',chapters:[{id:'one', title:'正文', text:body}]})
  const seed = normalizeStudyState(null).state
  seed.shelf.books.push(book)
  h.seed(JSON.stringify(seed))
  const run = cap => runStudyTool('coread_read', {bookId:book.id,limit:4500}, {
    assistantId:A.id, load:h.raw, save:async text=>h.seed(text), resultCap:cap,
  })
  let offset=0
  for (const cap of [1500,4100,6000]) {
    const result=await run(cap)
    assert.ok(JSON.stringify(result).length <= cap)
    assert.equal(result.offset,offset)
    assert.equal(result.text,body.slice(offset,result.nextOffset))
    assert.ok(result.text.length>0)
    offset=result.nextOffset
    const progress=normalizeStudyState(h.raw()).state.shelf.progress[book.id+'::'+A.id]
    assert.equal(progress.offset,offset)
  }
  const before=h.raw()
  await assert.rejects(run(10), /未推进阅读进度/)
  assert.equal(h.raw(),before)
})

test('存储返回未落盘状态时助手不能声称已保存，失败不阻塞后续事务', async () => {
  for (const status of ['skipped-unwarmed','superseded']) {
    await assert.rejects(runStudyTool('study_room',{operation:'create',title:'未保存'},{
      assistantId:A.id,load:()=>null,save:async()=>status,
    }),/未落盘/)
  }
  const h=harness()
  const result=await h.run(A.id,'study_room',{operation:'create',title:'后续正常'})
  assert.equal(result.ok,true)
})

test('单间书房形状坏：就地隔离保留原文、报错、共读与另一间不被覆盖', async () => {
  const brokenStudy = { items: '不是数组', folders: [{ id: 'f1', name: '原文别丢' }] }
  const h = harness()
  h.seed(JSON.stringify({
    version: 1,
    studies: { [A.id]: brokenStudy },
    shelf: { books: [], progress: {}, annotations: [], reviews: [] },
  }))
  const normalized = normalizeStudyState(h.raw())
  assert.equal(normalized.broken, false)
  assert.deepEqual(normalized.brokenStudies, [A.id])
  assert.deepEqual(normalized.state.studies[A.id], brokenStudy)
  await assert.rejects(h.run(A.id, 'study_room', { operation: 'list' }), /隔离保留/)
  await assert.rejects(
    h.run(A.id, 'study_room', { operation: 'create', title: '新日记', body: 'x' }), /隔离保留/)
  assert.deepEqual(JSON.parse(h.raw()).studies[A.id], brokenStudy)
  // 另一间书房 + 共读照常写，坏书房原文原样带走。
  await h.run(B.id, 'study_room', { operation: 'create', title: '言朔日记', body: '内容' })
  await h.run(B.id, 'coread_shelf', { operation: 'shelve', title: '共读书', text: chapterText('共', 1) })
  const after = JSON.parse(h.raw())
  assert.deepEqual(after.studies[A.id], brokenStudy)
  assert.equal(after.studies[B.id].items.length, 1)
  assert.equal(after.shelf.books.length, 1)
  // 对方列书房不因坏间崩掉，坏间单件不外露。
  const theirs = await h.run(B.id, 'study_room', { operation: 'list' })
  assert.equal(theirs.sharedWithMe.length, 0)
  assert.deepEqual(normalizeStudyState(null).brokenStudies, [])
})

test('书评/笔记防剧透：按作者写作进度遮蔽，自己写的不遮，存量无位置读完才露', async () => {
  const h = harness()
  const book = (await h.run(A.id, 'coread_shelf', {
    operation: 'shelve', title: '剧透书', text: chapterText('剧', 3),
  })).book
  // A 读到第 3 章写书评（自动记位置），B 还没开始：B 看到遮蔽、无标题正文。
  await h.run(A.id, 'coread_progress', { operation: 'set', bookId: book.id, chapterIndex: 2, offset: 10 })
  const written = await h.run(A.id, 'coread_review', {
    operation: 'add', bookId: book.id, kind: 'review', title: '结局大反转', text: '凶手是管家',
  })
  assert.equal(written.review.chapterIndex, 2)
  const maskedForB = await h.run(B.id, 'coread_review', { operation: 'list', bookId: book.id })
  assert.equal(maskedForB.reviews.length, 1)
  assert.equal(maskedForB.reviews[0].masked, true)
  assert.equal(maskedForB.reviews[0].title, undefined)
  assert.equal(maskedForB.reviews[0].text, undefined)
  // 作者自己全可见；B 明确 reveal 可展开；B 读到第 3 章后自动可见。
  const own = await h.run(A.id, 'coread_review', { operation: 'list', bookId: book.id })
  assert.equal(own.reviews[0].masked, false)
  assert.match(own.reviews[0].text, /凶手/)
  const revealed = await h.run(B.id, 'coread_review', { operation: 'list', bookId: book.id, reveal: true })
  assert.equal(revealed.reviews[0].masked, false)
  await h.run(B.id, 'coread_progress', { operation: 'set', bookId: book.id, chapterIndex: 2, offset: 10 })
  const caughtUp = await h.run(B.id, 'coread_review', { operation: 'list', bookId: book.id })
  assert.equal(caughtUp.reviews[0].masked, false)
  // 顾惟视角：他的笔记不对他遮；A 的书评在他没读到时遮；存量无位置
  // 书评遮到读完为止。
  const { state } = normalizeStudyState(h.raw())
  state.shelf.reviews.push(
    { id: 'user-note', bookId: book.id, authorId: 'user', kind: 'note', title: '我的笔记',
      text: '我自己的感想', chapterIndex: 2, offset: 0,
      createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z' },
    { id: 'legacy-review', bookId: book.id, authorId: A.id, kind: 'review', title: '旧书评',
      text: '存量剧透', chapterIndex: null, offset: null,
      createdAt: '2026-12-26T00:00:00.000Z', updatedAt: '2026-12-26T00:00:00.000Z' },
  )
  const forUser = visibleReviews(state, book.id, 'user')
  assert.equal(forUser.find(row => row.id === 'user-note').masked, false)
  assert.equal(forUser.find(row => row.id === written.review.id).masked, true)
  assert.equal(forUser.find(row => row.id === 'legacy-review').masked, true)
  state.shelf.progress[book.id + '::user'] = {
    bookId: book.id, readerId: 'user', chapterIndex: 2, offset: 999,
    finishedAt: '2026-12-26T01:00:00.000Z', updatedAt: '2026-12-26T01:00:00.000Z',
  }
  const finished = visibleReviews(state, book.id, 'user')
  assert.ok(finished.every(row => row.masked === false))
})

test('书房加载失败不转圈：界面露原因可重试（源码断言）', () => {
  const ui = readFileSync(new URL('../src/StudyRoom.tsx', import.meta.url), 'utf8')
  assert.match(ui, /loadError/)
  assert.match(ui, /书房暂时读不到（不是空书房）/)
  assert.match(ui, /共读数据暂时读不到（不是空书架）/)
  assert.match(ui, /重试加载/)
  assert.match(ui, /visibleReviews\(state,book\.id,USER_READER_ID\)/)
})
