// P1-7 书房/糖罐/相册分享只读 + 作者标记；P1-11 能力清单主题文案改真。
// 口径（报告推荐）：分享给另一位收只读（顾惟界面不能替助手分享/取消）；
// 改/删保留方便，但新建/编辑必须带作者/最后修改标记，助手分得清。
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import 'fake-indexeddb/auto'
import { mutateStudyState, normalizeStudyState, runStudyTool, studyOf } from '../src/studyRoom.mjs'
import { readSugarJar, removeSugarCard, runSugarJarTool, saveSugarCard } from '../src/sugarJar.mjs'
import { addAlbumPhoto, editAlbumPhoto, listAlbum } from '../src/albumStore.mjs'
import { runPrivateAlbumTool } from '../src/privateAlbum.mjs'
import { buildCapabilities } from '../src/capabilities.mjs'

const src = name => readFileSync(new URL('../src/' + name, import.meta.url), 'utf8')
const A = { id: 'p17-a', name: '甲' }
const B = { id: 'p17-b', name: '乙' }

test('P1-7 书房：作者标记、顾惟改删留方便但标 user、分享只能助手自己决定', async () => {
  let raw = null
  const ctx = who => ({
    assistantId: who, assistants: [A, B],
    load: () => raw, save: async text => { raw = text },
  })
  const created = await runStudyTool('study_room',
    { operation: 'create', kind: 'diary', title: '甲的日记', body: '正文' }, ctx(A.id))
  assert.equal(created.item.authorId, A.id)
  assert.equal(created.item.lastEditedBy, A.id)
  const id = created.item.id

  // 另一位座位：未分享列不到/读不到/改删分享都动不了。
  assert.equal((await runStudyTool('study_room', { operation: 'list' }, ctx(B.id))).sharedWithMe.length, 0)
  await assert.rejects(runStudyTool('study_room', { operation: 'read', id }, ctx(B.id)), /找不到/)
  await assert.rejects(runStudyTool('study_room', { operation: 'update', id, body: '篡改' }, ctx(B.id)), /找不到/)
  await assert.rejects(runStudyTool('study_room', { operation: 'delete', id }, ctx(B.id)), /找不到/)
  await assert.rejects(runStudyTool('study_room', { operation: 'share', id, shareTo: 'peer' }, ctx(B.id)), /找不到/)

  // 顾惟座位（界面同款 mutate）：新建标 user；编辑甲的单件不改作者、标 lastEditedBy=user。
  await mutateStudyState(ctx(A.id), state => {
    const study = studyOf(state, A.id)
    study.items.unshift({
      id: 'user-item', kind: 'draft', title: '顾惟放的', body: 'x', folderId: null,
      tags: [], sharedTo: [], archived: false, authorId: 'user', lastEditedBy: 'user',
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    })
    const row = study.items.find(item => item.id === id)
    row.body = '顾惟改过'; row.lastEditedBy = 'user'
  })
  const mine = await runStudyTool('study_room', { operation: 'list' }, ctx(A.id))
  const userItem = mine.items.find(item => item.id === 'user-item')
  assert.equal(userItem.authorId, 'user')
  const edited = mine.items.find(item => item.id === id)
  assert.equal(edited.authorId, A.id, '顾惟编辑不冒充作者')
  assert.equal(edited.lastEditedBy, 'user')

  // 甲自己分享给乙后：乙只读可见，改/删/再分享全拦；作者标记随行。
  await runStudyTool('study_room', { operation: 'share', id, shareTo: 'peer' }, ctx(A.id))
  const shared = await runStudyTool('study_room', { operation: 'list' }, ctx(B.id))
  assert.equal(shared.sharedWithMe.length, 1)
  assert.equal(shared.sharedWithMe[0].readOnly, true)
  assert.equal(shared.sharedWithMe[0].authorId, A.id)
  assert.equal(shared.sharedWithMe[0].lastEditedBy, 'user')
  const read = await runStudyTool('study_room', { operation: 'read', id }, ctx(B.id))
  assert.equal(read.readOnly, true)
  await assert.rejects(runStudyTool('study_room', { operation: 'update', id, body: '篡改' }, ctx(B.id)), /找不到/)
  await assert.rejects(runStudyTool('study_room', { operation: 'delete', id }, ctx(B.id)), /找不到/)
  await assert.rejects(runStudyTool('study_room', { operation: 'unshare', id, shareTo: 'peer' }, ctx(B.id)), /找不到/)

  // 存量无标记单件：作者为空串，不冒充。
  const legacy = normalizeStudyState(JSON.stringify({
    version: 1,
    studies: { [A.id]: { folders: [], items: [{ id: 'old', kind: 'diary', title: '旧', body: 'x' }] } },
    shelf: { books: [], progress: {}, annotations: [], reviews: [] },
  }))
  assert.equal(legacy.state.studies[A.id].items[0].authorId, '')
  assert.equal(legacy.state.studies[A.id].items[0].lastEditedBy, '')

  // 界面座位：无分享按钮/确认框残留，只显示只读分享状态；改删入口保留。
  const ui = src('StudyRoom.tsx')
  assert.doesNotMatch(ui, /toggleShare|分享给\{peer|确认分享/)
  assert.match(ui, /分享状态（只读）/)
  assert.match(ui, /只能由\{scope\.name\}自己用工具决定/)
  assert.match(ui, /authorId:USER_READER_ID,lastEditedBy:USER_READER_ID/)
  assert.match(ui, />编辑</)
  assert.match(ui, />删除</)
})

test('P1-7 糖罐：作者标记、另一位隔离、无分享入口', () => {
  const rows = new Map()
  const storage = { getItem: k => rows.get(k) ?? null, setItem: (k, v) => rows.set(k, v) }
  const saved = runSugarJarTool(storage, A.id, { operation: 'save', kind: 'code', source: '1+1', title: '甲的卡' })
  assert.equal(readSugarJar(storage, A.id)[0].authorId, A.id)
  assert.equal(readSugarJar(storage, A.id)[0].lastEditedBy, A.id)

  // 顾惟座位新建标 user；编辑甲的卡不改作者、标 lastEditedBy=user。
  const userCard = saveSugarCard(storage, A.id, { title: '顾惟放的', source: '2+2', kind: 'code', actorId: 'user' })
  assert.equal(userCard.authorId, 'user')
  const edited = saveSugarCard(storage, A.id,
    { id: saved.id, title: '甲的卡（顾惟改）', source: '1+2', kind: 'code', actorId: 'user' })
  assert.equal(edited.authorId, A.id)
  assert.equal(edited.lastEditedBy, 'user')
  const list = runSugarJarTool(storage, A.id, { operation: 'list' })
  assert.equal(list.cards.find(card => card.id === saved.id).lastEditedBy, 'user')
  assert.equal(runSugarJarTool(storage, A.id, { operation: 'get', id: saved.id }).authorId, A.id)

  // 另一位座位：看不到、删不掉、拿 id 塞不进自己罐；工具伪造作者不生效。
  assert.deepEqual(readSugarJar(storage, B.id), [])
  assert.equal(removeSugarCard(storage, B.id, saved.id), false)
  assert.throws(() => saveSugarCard(storage, B.id, { id: saved.id, source: 'x', kind: 'code' }), /不在当前/)
  const forged = runSugarJarTool(storage, B.id,
    { operation: 'save', kind: 'code', source: '3+3', authorId: 'user', lastEditedBy: 'user' })
  assert.equal(readSugarJar(storage, B.id).find(card => card.id === forged.id).authorId, B.id)

  const ui = src('SugarJar.tsx')
  assert.match(ui, /actorId:'user'/)
  assert.match(ui, /没有分享给另一位的入口/)
  assert.match(ui, /作者未标记（旧卡片）/)
})

test('P1-7 相册：savedBy/editedBy 标记、另一位隔离、分享只能助手自己', async () => {
  const values = new Map()
  globalThis.localStorage = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) }
  const png = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])], { type: 'image/png' })
  const assistants = [{ id: 'p17-album-a', name: '甲' }, { id: 'p17-album-b', name: '乙' }]
  const resolveImage = async () => ({ blob: png, sourceKind: 'chat', messageId: 'm1', senderName: '顾惟' })
  const run = (who, args) => runPrivateAlbumTool('private_album', args, { assistantId: who, assistants, resolveImage })

  const saved = await run(assistants[0].id, { operation: 'save', messageId: 'm1', note: '甲存的' })
  assert.equal(saved.photo.savedBy, 'assistant')
  assert.equal(saved.photo.editedBy, 'assistant')

  // 顾惟座位改备注（界面同款 editedBy=user）：存入者不变、最后修改标 user。
  await editAlbumPhoto(assistants[0].id, saved.photo.id, { note: '顾惟改的备注', editedBy: 'user' })
  const got = await run(assistants[0].id, { operation: 'get', id: saved.photo.id })
  assert.equal(got.photo.savedBy, 'assistant')
  assert.equal(got.photo.editedBy, 'user')
  // 顾惟导入标 user。
  const imported = await addAlbumPhoto(assistants[0].id, png, { savedBy: 'user', editedBy: 'user', sourceKind: 'import' })
  assert.equal(imported.savedBy, 'user')
  assert.equal(imported.editedBy, 'user')

  // 另一位座位：列不到/改删分享都动不了。
  assert.equal((await run(assistants[1].id, { operation: 'list' })).total, 0)
  await assert.rejects(run(assistants[1].id, { operation: 'update', id: saved.photo.id, note: '篡改' }), /找不到/)
  await assert.rejects(run(assistants[1].id, { operation: 'delete', id: saved.photo.id }), /找不到/)
  await assert.rejects(run(assistants[1].id,
    { operation: 'share', id: saved.photo.id, targetAssistantId: assistants[0].id }), /找不到/)

  // 甲自己分享：复制一份带分享者标记，原件还在。
  const shared = await run(assistants[0].id,
    { operation: 'share', id: saved.photo.id, targetAssistantId: assistants[1].id })
  assert.equal(shared.photo.sourceKind, 'shared')
  assert.equal(shared.photo.sharedFromName, '甲')
  assert.equal((await listAlbum(assistants[0].id)).length, 2)
  assert.equal((await listAlbum(assistants[1].id)).length, 1)

  const ui = src('PhotoAlbum.tsx')
  assert.match(ui, /editedBy:'user'/)
  assert.match(ui, /分享由助手决定/)
  assert.match(ui, /备注\/状态最后由你改过/)
})

test('P1-7 糖果柜保持只读串门：不改柜子、不通知', () => {
  const ui = src('CandyCabinet.tsx')
  assert.match(ui, /只读，不改柜子、不通知 AI/)
  assert.doesNotMatch(ui, /confirmDialog|removeSugar|toggleShare/)
})

test('P1-11 能力清单与标签文案与实际主题切换一致，无冻结/暂存残口', () => {
  const cap = buildCapabilities({ toolNames: ['theme_pack_list', 'theme_pack_apply', 'theme_pack_save'] })
  const theme = cap.categories.find(row => row.id === 'theme-widget')
  assert.match(theme.what, /立即应用/)
  assert.match(theme.what, /内置只有花笺/)
  assert.match(theme.what, /夜白、噗叽抓娃娃、我的蜡笔本、晴空电台是可导入/)
  assert.doesNotMatch(theme.what, /内置（花笺、夜白）/)
  assert.match(theme.what, /切回花笺/)
  assert.doesNotMatch(theme.what, /冻结|暂存|未生效/)
  // 同文件同类残口：来电 daily、书房/糖罐/相册分享只读口径。
  const all = cap.categories.map(row => row.what).join('\n')
  assert.doesNotMatch(all, /皮肤冻结|暂存未生效/)
  assert.match(cap.categories.find(row => row.id === 'call').what, /daily=true 每天/)
  assert.match(cap.categories.find(row => row.id === 'study').what, /不能替你分享给另一位/)
  assert.match(cap.categories.find(row => row.id === 'sugar').what, /没有分享给另一位的入口/)
  assert.match(cap.categories.find(row => row.id === 'album').what, /没有分享入口/)

  for (const file of ['toolCalls.ts', 'toolPolicyLabels.mjs']) {
    const labels = src(file)
    assert.doesNotMatch(labels, /暂存/, file)
    assert.match(labels, /theme_pack_apply: ?'[^']*应用'/, file)
    assert.match(labels, /theme_pack_save: ?'[^']*保存并应用'/, file)
    assert.match(labels, /incoming_call: ?'通话 · 来电响铃'/, file)
    assert.match(labels, /schedule_incoming_call: ?'通话 · 定来电'/, file)
  }
  // 实际切换行为对账：皮肤开着、apply 立即应用、切回花笺清 active。
  assert.match(src('plainBase.ts'), /ENABLE_THEME_SKINS = true/)
  const app = src('App.tsx')
  assert.match(app, /theme_pack_apply',description:\(ENABLE_THEME_SKINS\?'按名字或 id 选择已安装或内置美化包，并立即应用。'[\s\S]{0,80}themeCatalogNote\(\)/)
  assert.match(app, /setStoredActivePack\(selected\?\.id\|\|''\)/)
})
