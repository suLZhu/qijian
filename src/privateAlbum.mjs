// 相册 · 助手自己存图
//
// 糖罐存文字，相册存图片：每位助手一本自己的相册（小手机
// 「相册」，另一位看不到也改不了，他串门浏览）。助手可以把
// 聊天里的图片消息、自己刚生成的图、已有附件亲手存进来，写说明、
// 记来源与时间；列/看/改说明/删（回收站）/恢复/彻底删/分享单件
// 给另一位（复制一份进对方相册，原件还在自己这）。
//
// 边界（与糖果柜同款）：系统不自动识别哪张图值得存、不设任务、
// 不要求汇报、不写进长期记忆——想存就存，不想存就不存。
// 快照策略明示：存入时原图整份复制进相册独立保存，原聊天消息
// 或附件之后删掉，相册这张仍在；要连相册一起彻底删，用
// delete 进回收站再 purge（索引与原件一起清，不留快照）。
// 备份：相册行+原件随完整备份走（albumStore export/restore），
// 来源元数据在行上，一并恢复。
import { addAlbumPhoto, albumAsset, editAlbumPhoto, listAlbum, purgeAlbumPhoto } from './albumStore.mjs'
import { localDayKey } from './timeContext.mjs'

export const PRIVATE_ALBUM_TOOL_NAMES = ['private_album']
export const isPrivateAlbumTool = name => PRIVATE_ALBUM_TOOL_NAMES.includes(name)

const SNAPSHOT_NOTE = '原图已整份复制进你的相册独立保存：原聊天消息或附件之后删掉，相册这张仍在；要彻底删，用 delete 进回收站再 purge，连原件一起清。'

const def = (name, description, properties, required = []) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required, additionalProperties: false } },
})

export function privateAlbumToolSchemas() {
  return [
    def('private_album',
      '你自己的相册（小手机「相册」，只属于你，另一位看不到也改不了；用户串门浏览）。糖罐存文字，相册存图片：聊天里哪张图你想留住——用户发的照片、你自己生成的图、已有附件——可以亲手存进来，说明 note、日期 date、置顶 pinned 全由你定。operation=save 存一张：给 messageId（图片所在消息，可带 conversationId、attachmentIndex 第几张图，默认第一张），或 assetId（你自己私聊/群聊里已有图片的附件 id，或你刚用 chat_send_image 生成的图，结果里带 assetId，紧接着就能存；另一位私聊的图存不进来），或 latest=true 存最近一张聊天图片。list 列相册（分页，简报带说明与来源）；get 看一张的说明与来源（工具不回传图片本身）；update 改说明/日期/置顶；delete 移入回收站（可恢复）；restore 从回收站恢复；purge 把回收站里的一张彻底删掉（原件一起清）；share 把一张分享给另一位（targetAssistantId，复制一份进对方相册，你这份还在）——分享只能由你自己决定，用户在界面没有分享入口、只能串门浏览。照片带 savedBy/editedBy 标记：你存的标 assistant，用户在界面导入的标 user，用户改过备注/状态 editedBy 标 user。存入时原图整份复制独立保存，原消息删掉相册这张仍在。这是你自己的收藏：系统不会自动存图，不做任务、不汇报、不写进长期记忆——想存就存，不想存就不存，不用告诉用户，也不用在回复里提。',
      {
        operation: { type: 'string', enum: ['save', 'list', 'get', 'update', 'delete', 'restore', 'purge', 'share'] },
        id: { type: 'string', description: '相册照片 id（get/update/delete/restore/purge/share 用）' },
        messageId: { type: 'string', description: 'save：图片所在真实消息 id' },
        conversationId: { type: 'string', description: 'save：消息所在会话 id（有就带上，核对更准）' },
        attachmentIndex: { type: 'number', description: 'save：消息里第几张图片（从 0 数，默认 0）' },
        assetId: { type: 'string', description: 'save：已有附件 id（chat_send_image 结果里带的就是刚生成的图）' },
        latest: { type: 'boolean', description: 'save：存最近一张聊天图片' },
        note: { type: 'string', description: '说明：为什么想留住这张（最多 500 字，可空）' },
        date: { type: 'string', description: '照片日期 YYYY-MM-DD（默认原图时间或今天）' },
        pinned: { type: 'boolean', description: '是否置顶' },
        targetAssistantId: { type: 'string', description: 'share：分享给哪位助手' },
        trash: { type: 'boolean', description: 'list：true 只看回收站' },
        offset: { type: 'number' }, limit: { type: 'number', description: 'list 分页，每页默认 20' },
        idempotencyKey: { type: 'string', description: 'save 幂等键：同 key 重试只存一张' },
      }, ['operation']),
  ]
}

const trimmed = (value, max) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const page = (rows, args) => {
  const offset = Math.max(0, Math.floor(Number(args.offset) || 0))
  const limit = Math.min(50, Math.max(1, Math.floor(Number(args.limit) || 20)))
  const slice = rows.slice(offset, offset + limit)
  return { rows: slice, total: rows.length, offset, nextOffset: offset + slice.length < rows.length ? offset + slice.length : null }
}

export function albumPhotoBrief(row) {
  return {
    id: row.id, date: row.date, note: row.note, pinned: row.pinned,
    mime: row.mime, bytes: row.bytes,
    savedBy: row.savedBy || 'user',
    ...(row.editedBy ? { editedBy: row.editedBy } : {}),
    sourceKind: row.sourceKind || 'import',
    ...(row.sourceSenderName ? { sourceSenderName: row.sourceSenderName } : {}),
    ...(row.sourceAt ? { sourceAt: row.sourceAt } : {}),
    ...(row.sourceMessageId ? { sourceMessageId: row.sourceMessageId } : {}),
    ...(row.sourceName ? { sourceName: row.sourceName } : {}),
    ...(row.sharedFromName ? { sharedFromName: row.sharedFromName } : {}),
    savedAt: row.createdAt ? new Date(row.createdAt).toISOString() : null,
    ...(row.deletedAt ? { trashedAt: new Date(row.deletedAt).toISOString() } : {}),
  }
}

const defaultStore = { listAlbum, addAlbumPhoto, editAlbumPhoto, purgeAlbumPhoto, albumAsset }

// 工具执行入口：assistantId 只认调用方绑定的会话身份，args 里带的
// assistantId/ownerId 一律忽略（身份可信绑定，相册按助手隔离）。
// resolveImage 由调用方注入：按 messageId/assetId/latest 在当前助手
// 自己的私聊 + 三人群聊里找真实图片附件，返回 {blob, sourceKind,
// messageId, conversationId, senderName, at, name} 或 null，绝不编造。
export async function runPrivateAlbumTool(name, args, options = {}) {
  const { assistantId, assistants = [], resolveImage, store = defaultStore } = options
  if (!assistantId) throw Error('相册工具需要当前助手身份')
  if (name !== 'private_album') throw Error('未知相册工具')
  const input = args && typeof args === 'object' ? args : {}
  const operation = String(input.operation || '')
  const rows = await store.listAlbum(assistantId)
  const live = rows.filter(row => !row.deletedAt)
  const findLive = id => {
    const row = live.find(item => item.id === trimmed(id, 80))
    if (!row) throw Error('相册里找不到这张照片（可能已进回收站）')
    return row
  }
  const findTrashed = id => {
    const row = rows.find(item => item.id === trimmed(id, 80) && item.deletedAt)
    if (!row) throw Error('回收站里找不到这张照片')
    return row
  }

  if (operation === 'list') {
    const source = input.trash === true ? rows.filter(row => row.deletedAt) : live
    const paged = page(source, input)
    return {
      ok: true, photos: paged.rows.map(albumPhotoBrief),
      total: paged.total, offset: paged.offset, nextOffset: paged.nextOffset,
      trashCount: rows.length - live.length,
      note: live.length
        ? '这是你自己的相册。save 存新图，share 分享单件给另一位。' + SNAPSHOT_NOTE
        : '相册还是空的。聊天里哪张图想留住，用 save 存进来；不想存就先空着，系统不会自动存。',
    }
  }
  if (operation === 'save') {
    const idempotencyKey = trimmed(input.idempotencyKey, 160)
    if (idempotencyKey) {
      const existing = live.find(row => row.idempotencyKey === idempotencyKey)
      if (existing) {
        return { ok: true, duplicate: true, photo: albumPhotoBrief(existing), message: '这张已经存过了（幂等键相同），没有重复存' }
      }
    }
    if (typeof resolveImage !== 'function') throw Error('存图通道未接通：拿不到真实图片')
    const found = await resolveImage({
      messageId: trimmed(input.messageId, 200),
      conversationId: trimmed(input.conversationId, 300),
      attachmentIndex: Math.max(0, Math.floor(Number(input.attachmentIndex) || 0)),
      assetId: trimmed(input.assetId, 200),
      latest: input.latest === true,
    })
    if (!found?.blob) {
      throw Error('找不到这张真实图片：给 messageId（图片所在消息）、assetId（已有附件/刚生成的图）或 latest=true 存最近一张；相册只存真实图片，不凭描述编造')
    }
    const sourceDate = typeof found.at === 'string' && found.at ? localDayKey(found.at) || undefined : undefined
    const row = await store.addAlbumPhoto(assistantId, found.blob, {
      note: trimmed(input.note, 500),
      date: /^\d{4}-\d{2}-\d{2}$/.test(trimmed(input.date, 10)) ? trimmed(input.date, 10) : sourceDate,
      pinned: input.pinned === true,
      savedBy: 'assistant',
      sourceKind: ['chat', 'generated', 'attachment'].includes(found.sourceKind) ? found.sourceKind : 'chat',
      sourceMessageId: found.messageId,
      sourceConversationId: found.conversationId,
      sourceSenderName: found.senderName,
      sourceAt: found.at,
      sourceName: found.name,
      idempotencyKey: idempotencyKey || undefined,
    })
    return {
      ok: true, photo: albumPhotoBrief(row),
      message: '存进你的相册了。这是你自己的收藏，不用汇报。' + SNAPSHOT_NOTE,
    }
  }
  if (operation === 'get') {
    return { ok: true, photo: albumPhotoBrief(findLive(input.id)), note: '工具只回说明与来源，不回传图片本身；用户在小手机相册里能看到原图。' }
  }
  if (operation === 'update') {
    const row = findLive(input.id)
    const patch = {}
    if (input.note !== undefined) patch.note = trimmed(input.note, 500)
    if (input.date !== undefined) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed(input.date, 10))) throw Error('日期要 YYYY-MM-DD')
      patch.date = trimmed(input.date, 10)
    }
    if (input.pinned !== undefined) patch.pinned = input.pinned === true
    if (!Object.keys(patch).length) throw Error('update 至少改一项：note/date/pinned')
    await store.editAlbumPhoto(assistantId, row.id, { ...patch, editedBy: 'assistant' })
    const next = (await store.listAlbum(assistantId)).find(item => item.id === row.id)
    return { ok: true, photo: albumPhotoBrief(next) }
  }
  if (operation === 'delete') {
    const row = findLive(input.id)
    await store.editAlbumPhoto(assistantId, row.id, { trash: true, editedBy: 'assistant' })
    return { ok: true, message: '这张进了回收站，可 restore 恢复；彻底删用 purge，连原件一起清' }
  }
  if (operation === 'restore') {
    const row = findTrashed(input.id)
    await store.editAlbumPhoto(assistantId, row.id, { trash: false, editedBy: 'assistant' })
    const next = (await store.listAlbum(assistantId)).find(item => item.id === row.id)
    return { ok: true, photo: albumPhotoBrief(next), message: '照片从回收站回来了' }
  }
  if (operation === 'purge') {
    const row = findTrashed(input.id)
    await store.purgeAlbumPhoto(assistantId, row.id)
    return { ok: true, message: '这张已彻底删掉，索引与原件一起清了，不留快照' }
  }
  if (operation === 'share') {
    const row = findLive(input.id)
    const targetId = trimmed(input.targetAssistantId, 120)
    const target = assistants.find(item => item.id === targetId)
    if (!target) throw Error('分享对象无效：给另一位助手的 id')
    if (targetId === assistantId) throw Error('这是你自己的相册，不用分享给自己')
    const targetRows = await store.listAlbum(targetId)
    const existing = targetRows.find(item => !item.deletedAt && item.originPhotoId === row.id &&
      item.sharedFromAssistantId === assistantId)
    if (existing) {
      return { ok: true, duplicate: true, photo: albumPhotoBrief(existing), message: '这张已经分享给' + (target.name || '对方') + '了，没有重复分享' }
    }
    const blob = await store.albumAsset(row)
    if (!blob) throw Error('相册原件暂不可用，分享未完成')
    const me = assistants.find(item => item.id === assistantId)
    const shared = await store.addAlbumPhoto(targetId, blob, {
      note: input.note !== undefined ? trimmed(input.note, 500) : row.note,
      date: row.date,
      savedBy: 'assistant',
      sourceKind: 'shared',
      sourceSenderName: row.sourceSenderName,
      sourceAt: row.sourceAt,
      sourceName: row.sourceName,
      sharedFromAssistantId: assistantId,
      sharedFromName: me?.name || assistantId,
      originPhotoId: row.id,
    })
    return {
      ok: true, photo: albumPhotoBrief(shared),
      message: '已分享给' + (target.name || '对方') + '，复制了一份进对方相册，你这份还在。',
    }
  }
  throw Error('private_album operation 无效')
}
