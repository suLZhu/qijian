// 备份 IndexedDB 附件：新备份只收集引用（编号/名/格式/池哈希），
// 字节进图片池；旧备份内嵌附件/主题素材照常恢复。旧备份没有
// indexed 字段时不修改现有数据。
import { applyLocalAttachments, listLocalAttachmentDescriptors, readLocalAttachmentBytes, rollbackLocalAttachments } from './localBackend.mjs'
import { readStoredCustomAssets, writeStoredCustomAssets } from './assetStore.mjs'

const defaults = { listLocalAttachmentDescriptors, readLocalAttachmentBytes, applyLocalAttachments, rollbackLocalAttachments, readStoredCustomAssets, writeStoredCustomAssets }
// 返回 {indexed:{attachments:[引用]}, descriptors:[入池描述符]}
export async function collectBackupIndexed(kind, ops = defaults, ids) {
  const data = {}
  let descriptors = []
  if (kind === 'full' || kind === 'chat') {
    const rows = ids?.size === 0 ? [] : await ops.listLocalAttachmentDescriptors(ids)
    data.attachments = rows.map(row => ({
      id: row.id, name: row.name, mime: row.mime,
      ...(row.createdAt ? { createdAt: row.createdAt } : {}),
    }))
    descriptors = rows.map(row => ({
      kind: 'attachment', id: row.id, label: '聊天附件 ' + (row.name || row.id),
      mime: row.mime, stamp: row.stamp, size: Number(row.size) || 0,
      loadBytes: async () => (await ops.readLocalAttachmentBytes(row.id)).bytes,
    }))
  }
  return { indexed: data, descriptors }
}
export async function applyBackupIndexed(kind, data, ops = defaults, { preserveExisting = false, replace = false, keepAttachmentIds = [] } = {}) {
  if (data == null) return async () => {}
  if (typeof data !== 'object' || Array.isArray(data)) throw new Error('附件与主题素材备份格式无效')
  const restoreAttachments = (kind === 'chat' || kind === 'full') && Object.hasOwn(data, 'attachments')
  const restoreAssets = kind === 'full' && Object.hasOwn(data, 'customAssets')
  if (restoreAttachments && !Array.isArray(data.attachments)) throw new Error('附件备份格式无效')
  if (restoreAssets && data.customAssets !== null && (typeof data.customAssets !== 'object' || Array.isArray(data.customAssets))) throw new Error('主题素材备份格式无效')
  let previousAttachments, previousAssets, assetsChanged = false
  const rollback = async () => {
    let failed = false
    if (previousAttachments) try { await ops.rollbackLocalAttachments(previousAttachments, { restoreBypass: true }) } catch { failed = true }
    if (assetsChanged) try { await ops.writeStoredCustomAssets(previousAssets, { restoreBypass: true }) } catch { failed = true }
    if (failed) throw new Error('附件或主题素材回滚失败，请保留备份并停止恢复')
  }
  try {
    if (restoreAssets) { previousAssets = await ops.readStoredCustomAssets(); await ops.writeStoredCustomAssets(data.customAssets, { restoreBypass: true }); assetsChanged = true }
    if (restoreAttachments) previousAttachments = await ops.applyLocalAttachments(data.attachments, { preserveExisting, replace, restoreBypass: true, keepIds: keepAttachmentIds })
    return rollback
  } catch (error) {
    try { await rollback(); error.restoreCleanFailure = true }
    catch (rollbackError) { error.restoreCleanFailure = false; error.rollbackError = rollbackError }
    throw error
  }
}
