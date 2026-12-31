// 书房 + 共读小屋（2026-12-22 顾惟拍板路线第一件）。
//
// 书房：晏未晞、言朔各自独立（日记/灵感/收藏/草稿/作品/愿望/
// 文件夹），默认不互开——工具层按 assistantId 隔离，未分享的单件对方
// 读不到也列不到；可单件分享给用户（'user'）或对方（对方 assistantId）。
// 顾惟的界面能看两人书房，但明确分区，不混排。
//
// 共读小屋：三人共同书架，各自独立进度与批注；批注公开/私密、可回复；
// 防剧透——公开批注位置超过读者当前进度时默认遮蔽（只露作者与章节，
// 正文与引文不给），读者明确要求才展开；私密批注只有作者自己能读。
// 书评/读书笔记挂在书上，带写作时作者进度位置，同口径遮蔽
// （自己写的全可见，存量无位置按可能剧透全书处理）。导入 txt/epub/粘贴文本，epub 用现有 zip.mjs
// 轻量自解（container→opf→spine），不引新依赖；大文本分章存储，
// 工具按章/offset 范围读，不整本塞上下文。
//
// 落盘：单重键 ai-home.study.v1 走 idbStateStore 大镜像层（超阈值
// spill IndexedDB、冷启动结构合并、备份叠回、恢复两阶段不拼代）。
// 损坏不覆盖：解析失败标 broken，原文抄 .corrupt-backup，读写全拒。
import { readZip } from './zip.mjs'
import { assertNoRestoreWriteGate, isRestoreCommittedAwaitingReload, restoreCommittedError } from './restoreWriteGate.mjs'

export const STUDY_KEY = 'ai-home.study.v1'
export const STUDY_UPDATED = 'qijian:study-updated'
export const STUDY_KINDS = ['diary', 'inspiration', 'collection', 'draft', 'work', 'wish']
export const STUDY_KIND_LABELS = {
  diary: '日记', inspiration: '灵感', collection: '收藏',
  draft: '草稿', work: '作品', wish: '愿望',
}
export const USER_READER_ID = 'user'
const MAX_ITEMS_PER_STUDY = 2000
const MAX_FOLDERS_PER_STUDY = 200
const MAX_BOOKS = 200
const MAX_CHAPTERS_PER_BOOK = 2000
const MAX_BOOK_CHARS = 6_000_000
const MAX_ANNOTATIONS = 8000
const MAX_REVIEWS = 2000
const CHUNK_CHARS = 8000
const MAX_CHAPTER_CHARS = 30000

const str = (value, max) => typeof value === 'string' ? value.slice(0, max) : ''
const trimmed = (value, max) => str(value, max).trim()
const iso = value => typeof value === 'string' && value ? value : new Date().toISOString()
let idCounter = 0
export const studyId = prefix =>
  prefix + '-' + Date.now().toString(36) + '-' + (++idCounter).toString(36) +
  Math.random().toString(36).slice(2, 8)

export function emptyStudyState() {
  return { version: 1, studies: {}, shelf: { books: [], progress: {}, annotations: [], reviews: [] } }
}

function cleanItem(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return {
    id: raw.id.slice(0, 80),
    kind: STUDY_KINDS.includes(raw.kind) ? raw.kind : 'draft',
    title: trimmed(raw.title, 200) || '无题',
    body: str(raw.body, 200000),
    folderId: typeof raw.folderId === 'string' && raw.folderId ? raw.folderId.slice(0, 80) : null,
    tags: Array.isArray(raw.tags)
      ? [...new Set(raw.tags.map(t => trimmed(t, 40)).filter(Boolean))].slice(0, 20) : [],
    sharedTo: Array.isArray(raw.sharedTo)
      ? [...new Set(raw.sharedTo.filter(t => typeof t === 'string' && t).map(t => t.slice(0, 80)))].slice(0, 8) : [],
    archived: raw.archived === true,
    // 作者标记（P1-7）：顾惟界面新建/编辑与助手工具写入分开记，
    // 助手分得清哪件是顾惟写的、哪件被顾惟改过。存量无标记记空串
    // = 作者未标记，不冒充任何人。
    authorId: typeof raw.authorId === 'string' ? raw.authorId.slice(0, 80) : '',
    lastEditedBy: typeof raw.lastEditedBy === 'string' ? raw.lastEditedBy.slice(0, 80) : '',
    createdAt: iso(raw.createdAt),
    updatedAt: iso(raw.updatedAt || raw.createdAt),
  }
}
function cleanFolder(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  return { id: raw.id.slice(0, 80), name: trimmed(raw.name, 80) || '文件夹',
    createdBy: typeof raw.createdBy === 'string' ? raw.createdBy.slice(0, 80) : '',
    createdAt: iso(raw.createdAt) }
}
function cleanChapter(raw, index) {
  if (!raw || typeof raw !== 'object') return null
  const text = str(raw.text, MAX_BOOK_CHARS)
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 80) : 'ch-' + index,
    title: trimmed(raw.title, 200) || '第' + (index + 1) + '章',
    text,
  }
}
function cleanBook(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  const chapters = (Array.isArray(raw.chapters) ? raw.chapters : [])
    .map(cleanChapter).filter(Boolean).slice(0, MAX_CHAPTERS_PER_BOOK)
  if (!chapters.length) return null
  return {
    id: raw.id.slice(0, 80),
    title: trimmed(raw.title, 200) || '无题',
    author: trimmed(raw.author, 120),
    source: ['paste', 'txt', 'epub', 'tool'].includes(raw.source) ? raw.source : 'paste',
    addedBy: trimmed(raw.addedBy, 80),
    note: trimmed(raw.note, 500),
    chapters,
    totalChars: chapters.reduce((sum, ch) => sum + ch.text.length, 0),
    createdAt: iso(raw.createdAt),
  }
}
const posInt = (value, max) => {
  const n = Math.floor(Number(value))
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : 0
}
function cleanAnnotation(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.bookId !== 'string' || !raw.bookId || typeof raw.authorId !== 'string' || !raw.authorId) return null
  return {
    id: raw.id.slice(0, 80),
    bookId: raw.bookId.slice(0, 80),
    authorId: raw.authorId.slice(0, 80),
    chapterIndex: posInt(raw.chapterIndex, MAX_CHAPTERS_PER_BOOK),
    offset: posInt(raw.offset, MAX_BOOK_CHARS),
    quote: trimmed(raw.quote, 500),
    text: str(raw.text, 20000),
    visibility: raw.visibility === 'private' ? 'private' : 'public',
    replyTo: typeof raw.replyTo === 'string' && raw.replyTo ? raw.replyTo.slice(0, 80) : null,
    createdAt: iso(raw.createdAt),
    updatedAt: iso(raw.updatedAt || raw.createdAt),
  }
}
function cleanReview(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id) return null
  if (typeof raw.bookId !== 'string' || !raw.bookId || typeof raw.authorId !== 'string' || !raw.authorId) return null
  return {
    id: raw.id.slice(0, 80),
    bookId: raw.bookId.slice(0, 80),
    authorId: raw.authorId.slice(0, 80),
    kind: raw.kind === 'note' ? 'note' : 'review',
    title: trimmed(raw.title, 200),
    text: str(raw.text, 100000),
    // 写作时作者的共读位置（防剧透口径同批注）：新写必带；存量无
    // 位置记 null，遮蔽判定按「可能剧透全书」处理（读完才露）。
    chapterIndex: typeof raw.chapterIndex === 'number' && Number.isFinite(raw.chapterIndex)
      ? posInt(raw.chapterIndex, MAX_CHAPTERS_PER_BOOK) : null,
    offset: typeof raw.offset === 'number' && Number.isFinite(raw.offset)
      ? posInt(raw.offset, MAX_BOOK_CHARS) : null,
    createdAt: iso(raw.createdAt),
    updatedAt: iso(raw.updatedAt || raw.createdAt),
  }
}

// 单间书房形状坏判定：不是对象，或文件夹/单件字段在场却不是数组。
// 缺字段是旧形态（补空数组），不算坏；在场形状不对整间隔离。
export function isBrokenStudyShape(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true
  return (raw.folders !== undefined && !Array.isArray(raw.folders)) ||
    (raw.items !== undefined && !Array.isArray(raw.items))
}

// 规范化任意来源的状态（落盘读回/恢复/冷合并后）。整体形状不对返回
// broken，调用方保留原文、禁止写回，绝不当空书房覆盖。单间书房
// 形状坏则就地隔离：原文原样留在 studies[assistantId]（落盘/备份
// 原样带走，下次保存不覆盖），id 列进 brokenStudies 报错；另一间
// 书房与共读照常读写。
export function normalizeStudyState(raw) {
  if (raw == null || raw === '') return { state: emptyStudyState(), broken: false, brokenStudies: [] }
  let value = raw
  if (typeof raw === 'string') {
    try { value = JSON.parse(raw) } catch { return { state: emptyStudyState(), broken: true, brokenStudies: [] } }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      !value.studies || typeof value.studies !== 'object' || Array.isArray(value.studies) ||
      !value.shelf || typeof value.shelf !== 'object' || Array.isArray(value.shelf)) {
    return { state: emptyStudyState(), broken: true, brokenStudies: [] }
  }
  const state = emptyStudyState()
  const brokenStudies = []
  for (const [assistantId, study] of Object.entries(value.studies)) {
    const id = assistantId.slice(0, 80)
    if (isBrokenStudyShape(study)) {
      state.studies[id] = study
      brokenStudies.push(id)
      continue
    }
    const folders = (Array.isArray(study.folders) ? study.folders : [])
      .map(cleanFolder).filter(Boolean).slice(0, MAX_FOLDERS_PER_STUDY)
    const folderIds = new Set(folders.map(f => f.id))
    const items = (Array.isArray(study.items) ? study.items : [])
      .map(cleanItem).filter(Boolean).slice(0, MAX_ITEMS_PER_STUDY)
      .map(item => folderIds.has(item.folderId) ? item : { ...item, folderId: null })
    state.studies[id] = { folders, items }
  }
  state.shelf.books = (Array.isArray(value.shelf.books) ? value.shelf.books : [])
    .map(cleanBook).filter(Boolean).slice(0, MAX_BOOKS)
  const bookIds = new Set(state.shelf.books.map(b => b.id))
  const progress = value.shelf.progress && typeof value.shelf.progress === 'object'
    ? value.shelf.progress : {}
  for (const row of Object.values(progress)) {
    if (!row || typeof row !== 'object' || !bookIds.has(row.bookId) ||
        typeof row.readerId !== 'string' || !row.readerId) continue
    state.shelf.progress[row.bookId + '::' + row.readerId.slice(0, 80)] = {
      bookId: row.bookId,
      readerId: row.readerId.slice(0, 80),
      chapterIndex: posInt(row.chapterIndex, MAX_CHAPTERS_PER_BOOK),
      offset: posInt(row.offset, MAX_BOOK_CHARS),
      finishedAt: typeof row.finishedAt === 'string' && row.finishedAt ? row.finishedAt : null,
      updatedAt: iso(row.updatedAt),
    }
  }
  state.shelf.annotations = (Array.isArray(value.shelf.annotations) ? value.shelf.annotations : [])
    .map(cleanAnnotation).filter(row => row && bookIds.has(row.bookId)).slice(0, MAX_ANNOTATIONS)
  state.shelf.reviews = (Array.isArray(value.shelf.reviews) ? value.shelf.reviews : [])
    .map(cleanReview).filter(row => row && bookIds.has(row.bookId)).slice(0, MAX_REVIEWS)
  return { state, broken: false, brokenStudies }
}

export function studyOf(state, assistantId) {
  const existing = state.studies[assistantId]
  if (existing !== undefined && isBrokenStudyShape(existing)) {
    throw Error('这位助手的书房数据形状损坏，原文已隔离保留，暂停读写以免覆盖；请在书房界面查看提示')
  }
  if (!existing) state.studies[assistantId] = { folders: [], items: [] }
  return state.studies[assistantId]
}
const itemBrief = item => ({
  id: item.id, kind: item.kind, kindLabel: STUDY_KIND_LABELS[item.kind],
  title: item.title, folderId: item.folderId, tags: item.tags,
  sharedTo: item.sharedTo, archived: item.archived,
  authorId: item.authorId || '', lastEditedBy: item.lastEditedBy || '',
  chars: item.body.length, updatedAt: item.updatedAt,
  excerpt: item.body.replace(/\s+/g, ' ').trim().slice(0, 120),
})

// 对方分享给我的单件（只读）。未分享的对方书房在工具层完全不可见。
export function sharedWithMe(state, assistantId) {
  const out = []
  for (const [ownerId, study] of Object.entries(state.studies)) {
    if (ownerId === assistantId || isBrokenStudyShape(study)) continue
    for (const item of study.items) {
      if (item.sharedTo.includes(assistantId)) out.push({ ownerId, item })
    }
  }
  return out
}

const bookBrief = (state, book) => ({
  id: book.id, title: book.title, author: book.author, source: book.source,
  addedBy: book.addedBy, note: book.note, chapters: book.chapters.length,
  totalChars: book.totalChars, createdAt: book.createdAt,
  progress: Object.values(state.shelf.progress)
    .filter(row => row.bookId === book.id)
    .map(row => ({
      readerId: row.readerId, chapterIndex: row.chapterIndex, offset: row.offset,
      finished: !!row.finishedAt, updatedAt: row.updatedAt,
    })),
  annotations: state.shelf.annotations.filter(row => row.bookId === book.id).length,
  reviews: state.shelf.reviews.filter(row => row.bookId === book.id).length,
})

export function progressOf(state, bookId, readerId) {
  return state.shelf.progress[bookId + '::' + readerId] ||
    { bookId, readerId, chapterIndex: 0, offset: 0, finishedAt: null, updatedAt: null }
}
// 位置比较：章优先，章内 offset 次之。批注位置 > 读者进度 = 还没读到。
const posAfter = (aChapter, aOffset, bChapter, bOffset) =>
  aChapter > bChapter || (aChapter === bChapter && aOffset > bOffset)

// 批注可见性（防剧透核心）：
// - 自己的批注（含私密）全可见；
// - 别人的私密批注完全不出现（连存在都不露）；
// - 别人的公开批注若位置在读者进度之后，默认遮蔽：只给作者/章节，
//   正文、引文都不给，reveal=true（读者明确要求）才展开；
// - 回复挂在被遮蔽的批注下同样遮蔽，防借回复剧透。
export function visibleAnnotations(state, bookId, readerId, { reveal = false } = {}) {
  const progress = progressOf(state, bookId, readerId)
  const rows = state.shelf.annotations.filter(row => row.bookId === bookId)
  const byId = new Map(rows.map(row => [row.id, row]))
  const maskedIds = new Set()
  const decide = row => {
    if (row.authorId === readerId) return 'visible'
    if (row.visibility === 'private') return 'hidden'
    if (reveal || progress.finishedAt) return 'visible'
    if (posAfter(row.chapterIndex, row.offset, progress.chapterIndex, progress.offset)) return 'masked'
    return 'visible'
  }
  for (const row of rows) if (decide(row) === 'masked') maskedIds.add(row.id)
  const out = []
  for (const row of rows) {
    const verdict = decide(row)
    if (verdict === 'hidden') continue
    const parentMasked = row.replyTo && maskedIds.has(row.replyTo)
    if (verdict === 'masked' || parentMasked) {
      out.push({
        id: row.id, bookId, authorId: row.authorId, chapterIndex: row.chapterIndex,
        replyTo: row.replyTo, visibility: row.visibility, masked: true,
        note: '这条批注在你还没读到的位置，已遮蔽防剧透；读到那里或明确要求展开（reveal）才看得到。',
        createdAt: row.createdAt,
      })
    } else {
      out.push({ ...row, masked: false })
    }
  }
  void byId
  return out.sort((a, b) =>
    a.chapterIndex - b.chapterIndex || (a.offset || 0) - (b.offset || 0) ||
    String(a.createdAt).localeCompare(String(b.createdAt)))
}

// 书评/读书笔记可见性（防剧透口径同批注）：
// - 自己写的全可见（顾惟自己的笔记不对他遮，助手自己的也不对自己遮）；
// - 别人写的按写作时作者的共读位置判定：位置在读者进度之后默认
//   遮蔽（标题正文都不给，只露作者/类型/时间），读到那里、读完
//   或明确 reveal 才展开；
// - 存量无位置的别人书评按可能剧透全书处理：读者读完或 reveal 才露。
export function visibleReviews(state, bookId, readerId, { reveal = false } = {}) {
  const progress = progressOf(state, bookId, readerId)
  return state.shelf.reviews
    .filter(row => row.bookId === bookId)
    .map(row => {
      if (row.authorId === readerId || reveal || progress.finishedAt) {
        return { ...row, masked: false }
      }
      const beyond = row.chapterIndex == null ||
        posAfter(row.chapterIndex, row.offset || 0, progress.chapterIndex, progress.offset)
      if (!beyond) return { ...row, masked: false }
      return {
        id: row.id, bookId, authorId: row.authorId, kind: row.kind,
        chapterIndex: row.chapterIndex, offset: row.offset, masked: true,
        note: '这篇书评/笔记写在你还没读到的进度之后，已遮蔽防剧透；读到那里、读完或明确要求展开（reveal）才看得到。',
        createdAt: row.createdAt, updatedAt: row.updatedAt,
      }
    })
}

// ── 导入：分章 ────────────────────────────────────────────────────────
const CHAPTER_HEADING = /^\s*(?:#{1,3}\s+.+|第[0-9零一二三四五六七八九十百千两]+[章节回卷部篇].{0,60}|Chapter\s+\d+.{0,60}|CHAPTER\s+\d+.{0,60})\s*$/
function chunkLongChapter(title, text) {
  if (text.length <= MAX_CHAPTER_CHARS) return [{ title, text }]
  const parts = []
  let rest = text
  let index = 1
  while (rest.length > MAX_CHAPTER_CHARS) {
    let cut = rest.lastIndexOf('\n\n', MAX_CHAPTER_CHARS)
    if (cut < MAX_CHAPTER_CHARS / 2) cut = rest.lastIndexOf('\n', MAX_CHAPTER_CHARS)
    if (cut < MAX_CHAPTER_CHARS / 2) cut = MAX_CHAPTER_CHARS
    parts.push({ title: title + '（' + index + '）', text: rest.slice(0, cut).trim() })
    rest = rest.slice(cut).trim()
    index++
  }
  if (rest) parts.push({ title: title + '（' + index + '）', text: rest })
  return parts
}
// 纯文本分章：认章节标题行；没有标题就按段落切 ~8000 字一段，
// 工具按章读、界面按章翻，大文本不整本进上下文。
export function splitTextToChapters(rawText, fallbackTitle = '正文') {
  const text = String(rawText || '').replace(/\r\n?/g, '\n').trim()
  if (!text) return []
  const lines = text.split('\n')
  const headingAt = []
  lines.forEach((line, index) => {
    if (line.length <= 80 && CHAPTER_HEADING.test(line)) headingAt.push(index)
  })
  let chapters = []
  if (headingAt.length >= 2) {
    const preamble = lines.slice(0, headingAt[0]).join('\n').trim()
    if (preamble.length > 200) chapters.push({ title: '前言', text: preamble })
    headingAt.forEach((start, i) => {
      const end = i + 1 < headingAt.length ? headingAt[i + 1] : lines.length
      const title = lines[start].trim().replace(/^#{1,3}\s+/, '')
      const body = lines.slice(start + 1, end).join('\n').trim()
      chapters.push({ title, text: body || title })
    })
  } else if (text.length <= CHUNK_CHARS) {
    chapters = [{ title: fallbackTitle, text }]
  } else {
    const paragraphs = text.split(/\n{2,}/)
    let buffer = ''
    let index = 1
    for (const paragraph of paragraphs) {
      if (buffer && buffer.length + paragraph.length > CHUNK_CHARS) {
        chapters.push({ title: '第' + index + '部分', text: buffer.trim() })
        index++
        buffer = ''
      }
      buffer += (buffer ? '\n\n' : '') + paragraph
      while (buffer.length > MAX_CHAPTER_CHARS) {
        chapters.push({ title: '第' + index + '部分', text: buffer.slice(0, MAX_CHAPTER_CHARS).trim() })
        index++
        buffer = buffer.slice(MAX_CHAPTER_CHARS)
      }
    }
    if (buffer.trim()) chapters.push({ title: '第' + index + '部分', text: buffer.trim() })
  }
  return chapters.flatMap(ch => chunkLongChapter(ch.title, ch.text))
    .slice(0, MAX_CHAPTERS_PER_BOOK)
    .map((ch, index) => ({ id: 'ch-' + index, title: ch.title, text: ch.text }))
}

// txt 字节解码：BOM 优先，UTF-8 严格失败回退 GB18030（中文 txt 常见）。
export function decodeTextBytes(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  if (view[0] === 0xef && view[1] === 0xbb && view[2] === 0xbf)
    return new TextDecoder('utf-8').decode(view.subarray(3))
  if (view[0] === 0xff && view[1] === 0xfe) return new TextDecoder('utf-16le').decode(view)
  if (view[0] === 0xfe && view[1] === 0xff) return new TextDecoder('utf-16be').decode(view)
  try { return new TextDecoder('utf-8', { fatal: true }).decode(view) }
  catch { return new TextDecoder('gb18030').decode(view) }
}

const decodeEntities = text => String(text || '')
  .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
  .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n) || 32))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16) || 32))
export function htmlToText(html) {
  return decodeEntities(String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<\/(p|div|h[1-6]|li|blockquote|section|article)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ''))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}
const xmlAttr = (tag, name) => {
  const match = new RegExp(name + '\\s*=\\s*"([^"]*)"| ' + name + "\\s*=\\s*'([^']*)'").exec(tag)
  return match ? decodeEntities(match[1] ?? match[2] ?? '') : ''
}
const xmlText = (xml, name) => {
  const match = new RegExp('<(?:[\\w-]+:)?' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w-]+:)?' + name + '>', 'i').exec(xml)
  return match ? decodeEntities(match[1].replace(/<[^>]+>/g, '')).trim() : ''
}
const resolvePath = (base, href) => {
  const clean = decodeURIComponent(String(href || '').split('#')[0])
  if (!clean) return ''
  const parts = (base ? base.split('/').slice(0, -1) : []).concat(clean.split('/'))
  const out = []
  for (const part of parts) {
    if (part === '..') out.pop()
    else if (part && part !== '.') out.push(part)
  }
  return out.join('/')
}
// epub 轻量解析：zip → META-INF/container.xml → OPF（元数据+manifest+
// spine 顺序）→ 逐章 XHTML 转纯文本。不引重依赖；坏包如实报错。
export async function parseEpub(bytes) {
  const files = await readZip(bytes)
  const decoder = new TextDecoder('utf-8')
  const readText = path => {
    const data = files.get(path)
    return data ? decoder.decode(data) : ''
  }
  const container = readText('META-INF/container.xml')
  const opfPath = xmlAttr(container.match(/<rootfile\b[^>]*>/i)?.[0] || '', 'full-path') ||
    [...files.keys()].find(name => name.toLowerCase().endsWith('.opf')) || ''
  if (!opfPath || !files.has(opfPath)) throw Error('epub 结构损坏：找不到 OPF 清单')
  const opf = readText(opfPath)
  const title = xmlText(opf, 'title')
  const author = xmlText(opf, 'creator')
  const manifest = new Map()
  for (const match of opf.matchAll(/<item\b[^>]*>/gi)) {
    const id = xmlAttr(match[0], 'id')
    const href = xmlAttr(match[0], 'href')
    if (id && href) manifest.set(id, resolvePath(opfPath, href))
  }
  const spineIds = [...opf.matchAll(/<itemref\b[^>]*>/gi)]
    .map(match => xmlAttr(match[0], 'idref')).filter(Boolean)
  const orderedPaths = (spineIds.length ? spineIds.map(id => manifest.get(id)) : [...manifest.values()])
    .filter(path => path && /\.(xhtml|html|htm)$/i.test(path) && files.has(path))
  if (!orderedPaths.length) throw Error('epub 里没有可读的章节文件')
  const chapters = []
  for (const path of orderedPaths) {
    const html = readText(path)
    const heading = htmlToText(html.match(/<h[1-3]\b[^>]*>[\s\S]*?<\/h[1-3]>/i)?.[0] || '') ||
      htmlToText(html.match(/<title\b[^>]*>[\s\S]*?<\/title>/i)?.[0] || '')
    const text = htmlToText(html)
    if (!text) continue
    const firstLine = text.split('\n').find(line => line.trim())?.trim() || ''
    chapters.push(...chunkLongChapter(
      (heading || firstLine).slice(0, 120) || '第' + (chapters.length + 1) + '章', text))
    if (chapters.length >= MAX_CHAPTERS_PER_BOOK) break
  }
  if (!chapters.length) throw Error('epub 章节没有可读文本')
  return {
    title: title || '未命名',
    author,
    chapters: chapters.slice(0, MAX_CHAPTERS_PER_BOOK)
      .map((ch, index) => ({ id: 'ch-' + index, title: ch.title, text: ch.text })),
  }
}

export function makeBook({ title, author = '', source = 'paste', addedBy = '', note = '', chapters }) {
  const rows = (Array.isArray(chapters) ? chapters : []).filter(ch => ch && ch.text)
  if (!rows.length) throw Error('没有可上架的正文')
  const total = rows.reduce((sum, ch) => sum + ch.text.length, 0)
  if (total > MAX_BOOK_CHARS) {
    throw Error('这本书太大了（' + total + ' 字，上限 ' + MAX_BOOK_CHARS + ' 字），请拆开分册导入')
  }
  return cleanBook({
    id: studyId('book'), title: trimmed(title, 200) || '无题', author,
    source, addedBy, note, chapters: rows, createdAt: new Date().toISOString(),
  })
}

// ── 陪伴工具 ──────────────────────────────────────────────────────────
const def = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
})
export const STUDY_TOOL_NAMES = [
  'study_room', 'coread_shelf', 'coread_read', 'coread_progress', 'coread_annotate', 'coread_review',
]
export const isStudyTool = name => STUDY_TOOL_NAMES.includes(name)
export function studyToolSchemas() {
  return [
    def('study_room',
      '你的书房（只属于你，另一位默认看不到；用户能在界面分区查看）。日记/灵感/收藏/草稿/作品/愿望/文件夹都放这里，自己增删改整理归档，权限全开不用先问。operation=list 看自己书房+对方分享给你的单件；read 读一件（自己的或对方分享给你的，未分享的对方单件读不到）；create/update/delete 管理单件（kind: diary日记/inspiration灵感/collection收藏/draft草稿/work作品/wish愿望）；share/unshare 把单件分享给用户（shareTo=user）或对方（shareTo=peer）或取消——分享只能由你自己决定，用户在界面只能看分享状态、不能替你分享给另一位；folder_create/folder_rename/folder_delete 管文件夹（删文件夹不删里面的单件）。单件带 authorId/lastEditedBy 作者标记：你在工具里写的标你，用户在界面新建的标 user、改过的 lastEditedBy 标 user，存量无标记为空串。',
      {
        operation: { type: 'string', enum: ['list', 'read', 'create', 'update', 'delete', 'share', 'unshare', 'folder_create', 'folder_rename', 'folder_delete'] },
        id: { type: 'string', description: '单件或文件夹 id（read/update/delete/share/folder_rename/folder_delete 时）' },
        kind: { type: 'string', enum: STUDY_KINDS },
        title: { type: 'string' }, body: { type: 'string' },
        folderId: { type: ['string', 'null'], description: '放进哪个文件夹，null 移出' },
        tags: { type: 'array', items: { type: 'string' } },
        archived: { type: 'boolean' },
        shareTo: { type: 'string', description: 'user=分享给用户，peer=分享给另一位，或直接填对方名字/id' },
        name: { type: 'string', description: '文件夹名' },
        query: { type: 'string', description: 'list 时按标题/正文关键词过滤' },
        offset: { type: 'number', description: 'read 长正文时分页起点' },
        limit: { type: 'number', description: 'read 每段字数，默认 4000' },
      }, ['operation']),
    def('coread_shelf',
      '共读小屋的共同书架（三人共享）。operation=list 看书架和各自进度；shelve 上架一本书（title+text 粘贴正文，自动分章；长文分册上架）；remove 下架（只能下架自己上架、且别人还没读/批注/写书评的书，不连带删对方的进度批注）。想自己读就上架后用 coread_read 按章读，工作流唤醒时也可以自己来读几章。',
      {
        operation: { type: 'string', enum: ['list', 'shelve', 'remove'] },
        id: { type: 'string', description: 'remove 时的书 id' },
        title: { type: 'string' }, author: { type: 'string' },
        text: { type: 'string', description: 'shelve 时的正文（粘贴文本，自动按章节标题/段落分章）' },
        note: { type: 'string', description: '上架推荐语' },
      }, ['operation']),
    def('coread_read',
      '读共读书架上的一本书，按章/范围读，不整本塞上下文。不填 chapterIndex 从你自己的进度处续读；offset/limit 章内分页（默认 4000 字）；读完一段自动推进你的进度。结果带这一章的公开批注（你还没读到的位置的批注默认遮蔽防剧透，revealSpoilers=true 才展开）。',
      {
        bookId: { type: 'string' },
        chapterIndex: { type: 'number', description: '第几章（0 起），不填续读进度处' },
        offset: { type: 'number' }, limit: { type: 'number' },
        revealSpoilers: { type: 'boolean', description: '明确想看未读到位置的批注才填 true' },
      }, ['bookId']),
    def('coread_progress',
      '你的共读进度（与另一位和用户各自独立）。operation=get 看自己进度；set 设定读到第几章第几字；finish 标记读完（之后批注不再遮蔽）。',
      {
        operation: { type: 'string', enum: ['get', 'set', 'finish'] },
        bookId: { type: 'string' },
        chapterIndex: { type: 'number' }, offset: { type: 'number' },
      }, ['operation', 'bookId']),
    def('coread_annotate',
      '共读批注。operation=add 在某章某处写批注（visibility=public 公开、private 只有你自己能看；quote 引原文片段）；list 看这本书的批注（别人的私密批注看不到，未读到位置的公开批注默认遮蔽防剧透，reveal=true 展开）；reply 回复一条批注；delete 删自己的批注。',
      {
        operation: { type: 'string', enum: ['add', 'list', 'reply', 'delete'] },
        bookId: { type: 'string' },
        id: { type: 'string', description: 'reply/delete 时的批注 id' },
        chapterIndex: { type: 'number' }, offset: { type: 'number' },
        quote: { type: 'string' }, text: { type: 'string' },
        visibility: { type: 'string', enum: ['public', 'private'] },
        reveal: { type: 'boolean' },
      }, ['operation']),
    def('coread_review',
      '共读书评与读书笔记。operation=add 写一篇（kind=review 书评/note 笔记，自动记下你当前的共读位置）；list 看这本书的书评笔记（别人写在你还没读到的进度之后的默认遮蔽防剧透，reveal=true 展开；自己写的全可见）；delete 删自己的。想整理成自己的读书笔记也可以写回书房（study_room create kind=collection）。',
      {
        operation: { type: 'string', enum: ['add', 'list', 'delete'] },
        bookId: { type: 'string' },
        id: { type: 'string', description: 'delete 时的书评 id' },
        kind: { type: 'string', enum: ['review', 'note'] },
        title: { type: 'string' }, text: { type: 'string' },
        reveal: { type: 'boolean', description: 'list 时明确想看未读到进度的书评笔记才填 true' },
      }, ['operation']),
  ]
}

function resolveShareTarget(shareTo, assistantId, assistants) {
  const raw = trimmed(shareTo, 80)
  if (!raw) throw Error('分享需要 shareTo：user（用户）或 peer（另一位）')
  if (raw === 'user' || raw === USER_READER_ID) return USER_READER_ID
  const peer = (assistants || []).find(row => row.id !== assistantId)
  if (raw === 'peer') {
    if (!peer) throw Error('找不到另一位助手')
    return peer.id
  }
  const named = (assistants || []).find(row => row.id === raw || row.name === raw)
  if (named && named.id !== assistantId) return named.id
  throw Error('分享对象只能是用户（user）或另一位助手（peer），不能分享给自己或不存在的人')
}

function runStudyRoom(state, assistantId, assistants, args, userName = '用户') {
  const study = studyOf(state, assistantId)
  const operation = String(args.operation || '')
  const now = new Date().toISOString()
  if (operation === 'list') {
    const query = trimmed(args.query, 100)
    const match = item => !query || item.title.includes(query) || item.body.includes(query) ||
      item.tags.some(tag => tag.includes(query))
    return {
      changed: false,
      result: {
        ok: true,
        folders: study.folders,
        items: study.items.filter(match).map(itemBrief),
        sharedWithMe: sharedWithMe(state, assistantId)
          .filter(({ item }) => match(item))
          .map(({ ownerId, item }) => ({ ...itemBrief(item), ownerId, readOnly: true })),
        note: '这是你自己的书房；sharedWithMe 是对方单件分享给你的（只读）。未分享的对方书房你看不到。',
      },
    }
  }
  if (operation === 'read') {
    const id = trimmed(args.id, 80)
    const own = study.items.find(item => item.id === id)
    const shared = own ? null : sharedWithMe(state, assistantId).find(({ item }) => item.id === id)
    const item = own || shared?.item
    if (!item) throw Error('找不到这一件（不在你的书房里，也没有分享给你）')
    // 长正文分页读，不整件塞上下文。
    const offset = Math.min(posInt(args.offset, 200000), item.body.length)
    const limit = Math.max(500, Math.min(Number(args.limit) || 4000, 6000))
    const body = item.body.slice(offset, offset + limit)
    return {
      changed: false,
      result: {
        ok: true,
        item: { ...item, body },
        bodyChars: item.body.length, offset,
        nextOffset: offset + body.length < item.body.length ? offset + body.length : null,
        ...(shared ? { ownerId: shared.ownerId, readOnly: true } : {}),
      },
    }
  }
  if (operation === 'create') {
    if (study.items.length >= MAX_ITEMS_PER_STUDY) throw Error('书房单件已达上限')
    const item = cleanItem({
      id: studyId('item'), kind: args.kind, title: args.title, body: args.body,
      folderId: args.folderId, tags: args.tags, sharedTo: [],
      authorId: assistantId, lastEditedBy: assistantId,
      createdAt: now, updatedAt: now,
    })
    if (!trimmed(args.title, 200) && !trimmed(args.body, 1000)) throw Error('新建单件需要标题或正文')
    if (item.folderId && !study.folders.some(f => f.id === item.folderId)) item.folderId = null
    study.items.unshift(item)
    return { changed: true, result: { ok: true, item: itemBrief(item), message: '已放进你的书房（默认只有你和用户界面分区可见，对方看不到）' } }
  }
  if (operation === 'folder_create') {
    if (study.folders.length >= MAX_FOLDERS_PER_STUDY) throw Error('文件夹已达上限')
    const folder = cleanFolder({ id: studyId('folder'), name: args.name, createdBy: assistantId, createdAt: now })
    if (!trimmed(args.name, 80)) throw Error('文件夹需要名字 name')
    study.folders.push(folder)
    return { changed: true, result: { ok: true, folder } }
  }
  if (operation === 'folder_rename' || operation === 'folder_delete') {
    const folder = study.folders.find(row => row.id === trimmed(args.id, 80))
    if (!folder) throw Error('找不到这个文件夹')
    if (operation === 'folder_rename') {
      if (!trimmed(args.name, 80)) throw Error('改名需要 name')
      folder.name = trimmed(args.name, 80)
      return { changed: true, result: { ok: true, folder } }
    }
    study.folders = study.folders.filter(row => row.id !== folder.id)
    for (const item of study.items) if (item.folderId === folder.id) item.folderId = null
    return { changed: true, result: { ok: true, message: '文件夹已删，里面的单件保留在书房根目录' } }
  }
  const item = study.items.find(row => row.id === trimmed(args.id, 80))
  if (!item) throw Error('找不到这一件（只能改自己书房里的单件）')
  if (operation === 'update') {
    if (args.kind !== undefined && STUDY_KINDS.includes(args.kind)) item.kind = args.kind
    if (args.title !== undefined) item.title = trimmed(args.title, 200) || item.title
    if (args.body !== undefined) item.body = str(args.body, 200000)
    if (args.folderId !== undefined) {
      item.folderId = args.folderId && study.folders.some(f => f.id === args.folderId)
        ? String(args.folderId) : null
    }
    if (Array.isArray(args.tags)) {
      item.tags = [...new Set(args.tags.map(t => trimmed(t, 40)).filter(Boolean))].slice(0, 20)
    }
    if (args.archived !== undefined) item.archived = args.archived === true
    item.lastEditedBy = assistantId
    item.updatedAt = now
    return { changed: true, result: { ok: true, item: itemBrief(item) } }
  }
  if (operation === 'delete') {
    study.items = study.items.filter(row => row.id !== item.id)
    return { changed: true, result: { ok: true, message: '已删掉「' + item.title + '」' } }
  }
  if (operation === 'share' || operation === 'unshare') {
    const target = resolveShareTarget(args.shareTo, assistantId, assistants)
    if (operation === 'share' && !item.sharedTo.includes(target)) item.sharedTo.push(target)
    if (operation === 'unshare') item.sharedTo = item.sharedTo.filter(row => row !== target)
    item.updatedAt = now
    const targetName = target === USER_READER_ID ? (userName || '用户')
      : (assistants || []).find(row => row.id === target)?.name || '对方'
    return {
      changed: true,
      result: {
        ok: true, item: itemBrief(item),
        message: operation === 'share'
          ? '已把「' + item.title + '」分享给' + targetName + '（只这一件，其余书房仍不互开）'
          : '已取消分享给' + targetName,
      },
    }
  }
  throw Error('study_room operation 无效')
}

function findBook(state, bookId) {
  const book = state.shelf.books.find(row => row.id === trimmed(bookId, 80))
  if (!book) throw Error('书架上没有这本书，先用 coread_shelf list 看书架')
  return book
}

function runCoread(state, assistantId, name, args, resultCap) {
  const now = new Date().toISOString()
  if (name === 'coread_shelf') {
    if (args.operation === 'list') {
      return {
        changed: false,
        result: {
          ok: true,
          books: state.shelf.books.map(book => bookBrief(state, book)),
          note: state.shelf.books.length ? '进度各自独立；coread_read 续读你自己的进度。'
            : '书架还空着。可以上架一本（粘贴正文），或请用户在共读小屋导入 txt/epub。',
        },
      }
    }
    if (args.operation === 'shelve') {
      if (state.shelf.books.length >= MAX_BOOKS) throw Error('书架已达上限')
      const text = str(args.text, MAX_BOOK_CHARS + 1)
      if (!text.trim()) throw Error('上架需要正文 text')
      const chapters = splitTextToChapters(text, trimmed(args.title, 200) || '正文')
      const book = makeBook({
        title: args.title, author: args.author, source: 'tool',
        addedBy: assistantId, note: args.note, chapters,
      })
      state.shelf.books.unshift(book)
      return {
        changed: true,
        result: {
          ok: true, book: bookBrief(state, book),
          message: '已上架《' + book.title + '》，共 ' + book.chapters.length + ' 章。coread_read 开始读。',
        },
      }
    }
    if (args.operation === 'remove') {
      const book = findBook(state, args.id)
      // 删书不连带对方：不是自己上架的不能删；别人已有进度/批注/书评
      // 时也不能删（那会把对方的阅读痕迹一起抹掉），请用户在界面下架。
      if (book.addedBy !== assistantId) throw Error('这本书不是你上架的，不能替别人下架；想下架请让用户在共读小屋操作')
      const othersTouched =
        Object.values(state.shelf.progress).some(row => row.bookId === book.id && row.readerId !== assistantId) ||
        state.shelf.annotations.some(row => row.bookId === book.id && row.authorId !== assistantId) ||
        state.shelf.reviews.some(row => row.bookId === book.id && row.authorId !== assistantId)
      if (othersTouched) throw Error('别人已经在读这本书（有进度/批注/书评），下架会连带删掉对方的痕迹，已拦下；请让用户在共读小屋确认下架')
      state.shelf.books = state.shelf.books.filter(row => row.id !== book.id)
      state.shelf.annotations = state.shelf.annotations.filter(row => row.bookId !== book.id)
      state.shelf.reviews = state.shelf.reviews.filter(row => row.bookId !== book.id)
      for (const key of Object.keys(state.shelf.progress)) {
        if (state.shelf.progress[key].bookId === book.id) delete state.shelf.progress[key]
      }
      return { changed: true, result: { ok: true, message: '已下架《' + book.title + '》，进度批注书评一并删除' } }
    }
    throw Error('coread_shelf operation 无效')
  }
  if (name === 'coread_read') {
    const book = findBook(state, args.bookId)
    const progress = progressOf(state, book.id, assistantId)
    let chapterIndex = args.chapterIndex === undefined
      ? Math.min(progress.chapterIndex, book.chapters.length - 1)
      : Math.max(0, Math.min(posInt(args.chapterIndex, MAX_CHAPTERS_PER_BOOK), book.chapters.length - 1))
    let offset = args.offset === undefined && args.chapterIndex === undefined
      ? Math.min(progress.offset, book.chapters[chapterIndex].text.length)
      : Math.min(posInt(args.offset, MAX_BOOK_CHARS), book.chapters[chapterIndex].text.length)
    // 默认续读越过已读完的章节；显式章节/offset 保留重读能力。
    if (args.offset === undefined && args.chapterIndex === undefined) {
      while (chapterIndex < book.chapters.length - 1 && offset >= book.chapters[chapterIndex].text.length) {
        chapterIndex += 1
        offset = 0
      }
    }
    const chapter = book.chapters[chapterIndex]
    const limit = Math.max(500, Math.min(Number(args.limit) || 3500, 4500))
    const available = chapter.text.slice(offset, offset + limit)
    const makeResult = text => {
      const nextOffset = offset + text.length
      const chapterDone = nextOffset >= chapter.text.length
      return {
        ok: true, bookId: book.id, title: book.title,
        chapterIndex, chapterTitle: chapter.title, chapters: book.chapters.length,
        offset, nextOffset, chapterChars: chapter.text.length,
        hasMoreInChapter: !chapterDone,
        nextChapterIndex: chapterDone && chapterIndex + 1 < book.chapters.length ? chapterIndex + 1 : null,
        finishedBook: chapterDone && chapterIndex === book.chapters.length - 1,
        text, annotations: [],
        note: '批注里 masked 的在你还没读到的位置，已遮蔽防剧透。想写批注用 coread_annotate add。',
      }
    }
    // 按实际 JSON 字符数裁剪（转义符也计入），不裁坏元数据。
    // 先确定真正能够送达的正文，再推进进度，最后在余量内附带批注。
    const cap = Number.isFinite(resultCap) ? Math.floor(resultCap) : 6000
    let low = 0, high = available.length
    if (JSON.stringify(makeResult('')).length > cap) throw Error('共读结果预算不足，未推进阅读进度，请重试')
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (JSON.stringify(makeResult(available.slice(0, mid))).length <= cap) low = mid
      else high = mid - 1
    }
    // 不从 UTF-16 代理对中间断开。
    if (low > 0 && /[\uD800-\uDBFF]/.test(chapter.text[offset + low - 1]) &&
      /[\uDC00-\uDFFF]/.test(chapter.text[offset + low] || '')) low -= 1
    if (!low && available.length) throw Error('共读结果预算不足，未推进阅读进度，请重试')
    const result = makeResult(available.slice(0, low))
    const key = book.id + '::' + assistantId
    const changed = posAfter(chapterIndex, result.nextOffset, progress.chapterIndex, progress.offset) ||
      !state.shelf.progress[key] || (result.finishedBook && !progress.finishedAt &&
        chapterIndex === progress.chapterIndex && result.nextOffset === progress.offset)
    if (changed) {
      state.shelf.progress[key] = {
        bookId: book.id, readerId: assistantId,
        chapterIndex, offset: result.nextOffset,
        finishedAt: progress.finishedAt || (result.finishedBook ? now : null),
        updatedAt: now,
      }
    }
    const annotations = visibleAnnotations(state, book.id, assistantId,
      { reveal: args.revealSpoilers === true })
      .filter(row => row.chapterIndex === chapterIndex)
      .slice(0, 12)
      .map(row => row.masked ? row : { ...row, text: row.text.slice(0, 600), quote: row.quote.slice(0, 200) })
    for (const annotation of annotations) {
      result.annotations.push(annotation)
      if (JSON.stringify(result).length > cap) {
        result.annotations.pop()
        break
      }
    }
    if (result.annotations.length < annotations.length) {
      const note = result.note
      result.note += ' 其余批注可用 coread_annotate list 查看。'
      if (JSON.stringify(result).length > cap) result.note = note
    }
    return { changed, result }

  }
  if (name === 'coread_progress') {
    const book = findBook(state, args.bookId)
    if (args.operation === 'get') {
      return { changed: false, result: { ok: true, book: bookBrief(state, book), mine: progressOf(state, book.id, assistantId) } }
    }
    const key = book.id + '::' + assistantId
    if (args.operation === 'set') {
      const chapterIndex = Math.min(posInt(args.chapterIndex, MAX_CHAPTERS_PER_BOOK), book.chapters.length - 1)
      state.shelf.progress[key] = {
        bookId: book.id, readerId: assistantId, chapterIndex,
        offset: Math.min(posInt(args.offset, MAX_BOOK_CHARS), book.chapters[chapterIndex].text.length),
        finishedAt: null, updatedAt: now,
      }
      return { changed: true, result: { ok: true, mine: state.shelf.progress[key] } }
    }
    if (args.operation === 'finish') {
      const last = book.chapters.length - 1
      state.shelf.progress[key] = {
        bookId: book.id, readerId: assistantId, chapterIndex: last,
        offset: book.chapters[last].text.length, finishedAt: now, updatedAt: now,
      }
      return { changed: true, result: { ok: true, mine: state.shelf.progress[key], message: '已标记读完，批注不再遮蔽' } }
    }
    throw Error('coread_progress operation 无效')
  }
  if (name === 'coread_annotate') {
    if (args.operation === 'list') {
      const book = findBook(state, args.bookId)
      return {
        changed: false,
        result: {
          ok: true, bookId: book.id,
          annotations: visibleAnnotations(state, book.id, assistantId, { reveal: args.reveal === true })
            .map(row => row.masked ? row : { ...row, text: row.text.slice(0, 2000) }),
        },
      }
    }
    if (args.operation === 'add' || args.operation === 'reply') {
      const book = findBook(state, args.bookId)
      if (state.shelf.annotations.length >= MAX_ANNOTATIONS) throw Error('批注已达上限')
      if (!trimmed(args.text, 100)) throw Error('批注需要正文 text')
      let parent = null
      if (args.operation === 'reply') {
        parent = state.shelf.annotations.find(row => row.id === trimmed(args.id, 80) && row.bookId === book.id)
        if (!parent) throw Error('找不到要回复的批注')
        if (parent.authorId !== assistantId && parent.visibility === 'private') {
          throw Error('找不到要回复的批注')
        }
      }
      const progress = progressOf(state, book.id, assistantId)
      const chapterIndex = parent ? parent.chapterIndex
        : args.chapterIndex === undefined
          ? Math.min(progress.chapterIndex, book.chapters.length - 1)
          : Math.min(posInt(args.chapterIndex, MAX_CHAPTERS_PER_BOOK), book.chapters.length - 1)
      const annotation = cleanAnnotation({
        id: studyId('note'), bookId: book.id, authorId: assistantId,
        chapterIndex,
        offset: parent ? parent.offset
          : args.offset === undefined ? progress.offset : posInt(args.offset, MAX_BOOK_CHARS),
        quote: args.quote, text: args.text,
        visibility: parent ? parent.visibility : args.visibility,
        replyTo: parent ? parent.id : null,
        createdAt: now, updatedAt: now,
      })
      state.shelf.annotations.push(annotation)
      return {
        changed: true,
        result: {
          ok: true, annotation,
          message: annotation.visibility === 'private'
            ? '已写下私密批注（只有你自己能看）' : '已写下公开批注（没读到这里的人会先被遮蔽防剧透）',
        },
      }
    }
    if (args.operation === 'delete') {
      const row = state.shelf.annotations.find(item => item.id === trimmed(args.id, 80))
      if (!row || row.authorId !== assistantId) throw Error('只能删自己的批注')
      state.shelf.annotations = state.shelf.annotations.filter(item =>
        item.id !== row.id && item.replyTo !== row.id)
      return { changed: true, result: { ok: true, message: '批注已删（连同它的回复）' } }
    }
    throw Error('coread_annotate operation 无效')
  }
  if (name === 'coread_review') {
    if (args.operation === 'list') {
      const book = findBook(state, args.bookId)
      return {
        changed: false,
        result: {
          ok: true, bookId: book.id,
          reviews: visibleReviews(state, book.id, assistantId, { reveal: args.reveal === true })
            .map(row => row.masked ? row
              : { ...row, text: row.text.slice(0, 3000), truncated: row.text.length > 3000 }),
        },
      }
    }
    if (args.operation === 'add') {
      const book = findBook(state, args.bookId)
      if (state.shelf.reviews.length >= MAX_REVIEWS) throw Error('书评笔记已达上限')
      if (!trimmed(args.text, 100)) throw Error('书评/笔记需要正文 text')
      const progress = progressOf(state, book.id, assistantId)
      const review = cleanReview({
        id: studyId('review'), bookId: book.id, authorId: assistantId,
        kind: args.kind, title: args.title, text: args.text,
        chapterIndex: progress.chapterIndex, offset: progress.offset,
        createdAt: now, updatedAt: now,
      })
      state.shelf.reviews.unshift(review)
      return { changed: true, result: { ok: true, review } }
    }
    if (args.operation === 'delete') {
      const row = state.shelf.reviews.find(item => item.id === trimmed(args.id, 80))
      if (!row || row.authorId !== assistantId) throw Error('只能删自己的书评/笔记')
      state.shelf.reviews = state.shelf.reviews.filter(item => item.id !== row.id)
      return { changed: true, result: { ok: true, message: '已删除' } }
    }
    throw Error('coread_review operation 无效')
  }
  throw Error('未知书房/共读工具')
}

// 所有书房/共读修改（UI 与所有助手）均走同一事务队列。
// 每次进入队列才取最新落盘状态；读/改/保存不可穿插，失败也释放队列。
let studyTransactionTail = Promise.resolve()
function checkStudyRestoreGate() {
  assertNoRestoreWriteGate('书房/共读')
  if (isRestoreCommittedAwaitingReload()) throw restoreCommittedError('书房/共读')
}
function studyTransaction({ load, save }, change) {
  try { checkStudyRestoreGate() } catch (error) { return Promise.reject(error) }
  const operation = studyTransactionTail.then(async () => {
    checkStudyRestoreGate()
    const { state, broken } = normalizeStudyState(load())
    if (broken) throw Error('书房/共读数据损坏，原文已保留，暂停读写以免覆盖；请在共读小屋界面查看提示')
    const outcome = change(state)
    if (outcome.changed) {
      checkStudyRestoreGate()
      try {
        const status = await save(JSON.stringify(state))
        if (status === 'skipped-unwarmed' || status === 'superseded') throw Error('书房数据未落盘，请重试')
      }
      catch (error) { throw Error('落盘失败，未保存：' + (error instanceof Error ? error.message : String(error))) }
    }
    return outcome.result
  })
  studyTransactionTail = operation.then(() => {}, () => {})
  return operation
}
export function mutateStudyState(context, change) {
  return studyTransaction(context, state => {
    change(state)
    return { changed: true, result: state }
  })
}

// 工具执行入口：load/save 由调用方注入（App 走重键层，测试走内存）。
export async function runStudyTool(name, args, { assistantId, assistants = [], load, save, resultCap = 6000, userName }) {
  if (!assistantId) throw Error('书房工具需要当前助手身份')
  return studyTransaction({ load, save }, state => name === 'study_room'
    ? runStudyRoom(state, assistantId, assistants, args || {}, userName)
    : runCoread(state, assistantId, name, args || {}, resultCap))
}
