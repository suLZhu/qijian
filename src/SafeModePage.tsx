// 安全模式自救页：主界面连崩时打开，不加载聊天与大库预热。
// 能做四件事：正常打开、导出整体备份、从本机备份/自动快照恢复、复制错误。
// 恢复走与备份中心相同的校验链（完整性清单 + 恢复前保险），不另开后门。
import { useEffect, useState } from 'react'
import './StartupErrorBoundary.css'
import { isLocalMode } from './apiBase.mjs'
import { localKeysForRestore, parseBackup, backupFileName, BACKUP_DIR_LABEL } from './backups.mjs'
import { attachBackupManifest, verifyBackupManifest } from './backupManifest.mjs'
import { bundleModeFromName, decodeBundle, mergeCategoryPayloads, parseBundle, saveVerifiedBackupFile } from './backupPlan.mjs'
import { buildBackupPayload, savePreRestoreBackup } from './backupService.mjs'
import { executeBackupRestore, needsRestoredSnapshotSync } from './backupRestore.mjs'
import { applyBackupIndexed } from './backupIndexed.mjs'
import { prepareBackupAttachments } from './backupAttachments.mjs'
import { prepareBackupStorage } from './backupStorage.mjs'
import { prepareBackupMcp } from './backupMcp.mjs'
import { snapshotTierFromName, SNAPSHOT_TIERS } from './autoSnapshot.mjs'
import { exitSafeMode, lastCrash, safeModeState } from './safeMode.mjs'
import { backupFilesAvailable, deleteBackupFile, listBackupFiles, listBackupFilesStrict, readBackupFile, saveBackupFile } from './nativeSystem.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import { confirmDialog } from './uiDialog'
import { UiDialogHost } from './UiDialogHost'
import './UiDialog.css'

type BackupFile = { name: string; size: number; modifiedAt: number }

function peopleIds(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem('ai-home.assistants') || '[]')
    return Array.isArray(list) ? list.map((item: any) => item?.id).filter((id: any) => typeof id === 'string' && id) : []
  } catch { return [] }
}

export default function SafeModePage() {
  const [files, setFiles] = useState<BackupFile[]>([])
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const crash = lastCrash(localStorage)
  const reason = safeModeState(localStorage).reason
  const native = backupFilesAvailable()

  useEffect(() => {
    if (native) setFiles((listBackupFiles() as BackupFile[]).slice().sort((a, b) => Number(b.modifiedAt) - Number(a.modifiedAt)))
  }, [native])

  async function exportBackup() {
    if (busy) return
    setBusy('export'); setError(''); setMessage('')
    try {
      const payload = await buildBackupPayload('full', peopleIds())
      const content = JSON.stringify(payload, null, 2)
      const name = backupFileName('full')
      if (native) {
        const savedName = await saveVerifiedBackupFile({
          name, content, list: listBackupFilesStrict, save: saveBackupFile,
          read: readBackupFile, remove: deleteBackupFile,
          validate: async (text: string) => { const parsed = parseBackup(text); if (parsed?.manifest) await verifyBackupManifest(parsed) },
        })
        setMessage('已保存到 ' + BACKUP_DIR_LABEL + savedName)
        setFiles((listBackupFiles() as BackupFile[]).slice().sort((a, b) => Number(b.modifiedAt) - Number(a.modifiedAt)))
      } else {
        const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
        const anchor = document.createElement('a')
        anchor.href = url; anchor.download = name; anchor.click()
        URL.revokeObjectURL(url)
        setMessage('已交给浏览器下载：' + name)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败')
    } finally { setBusy('') }
  }

  async function restore(file: BackupFile) {
    if (busy) return
    if (!isLocalMode()) { setError('服务器模式请正常打开后在备份中心恢复，安全模式只恢复本机数据。'); return }
    if (!await confirmDialog({title:'恢复备份',message:'用「' + file.name + '」覆盖当前整体数据？\n恢复前会先自动存一份当前数据的保险备份。',confirmLabel:'恢复'})) return
    setBusy(file.name); setError(''); setMessage('')
    try {
      const read = readBackupFile(file.name)
      if (!read?.ok) throw new Error(read?.error || '读取备份失败')
      const bundle = parseBundle(String(read.content || ''))
      const payload = bundle
        ? await attachBackupManifest(mergeCategoryPayloads(await decodeBundle(bundle)))
        : parseBackup(String(read.content || ''))
      if (payload.kind !== 'full') throw new Error('安全模式只恢复整体备份/自动备份，这份是分项备份。')
      const integrity = await verifyBackupManifest(payload)
      const converted = prepareBackupMcp(prepareBackupStorage(payload, 'full', localKeysForRestore(payload, 'full'), true), 'full', true)
      const local = converted.local
      const memoryBackup = local[LEGACY_MEMORY_KEY]
      delete local[LEGACY_MEMORY_KEY]
      await savePreRestoreBackup(peopleIds())
      const prepared = await prepareBackupAttachments('full', payload.data?.indexed, converted.server, true)
      await executeBackupRestore({
        storage: localStorage,
        local,
        markPending: needsRestoredSnapshotSync(local, 'full', true, converted.crossMode),
        memoryBackup,
        memoryTombstones: payload.data?.memoryTombstones,
        dreamBackup: payload.data?.dreaming,
        emotionBackup: payload.data?.emotionStates,
        useIndexedChats: true,
        applyIndexed: () => applyBackupIndexed('full', prepared.indexed),
        syncServer: async () => {},
      })
      setMessage('已恢复' + (integrity.verified ? '（完整性清单校验通过）' : '（旧备份无清单，未校验）') + '，正在正常打开…')
      exitSafeMode(localStorage)
      window.setTimeout(() => window.location.reload(), 800)
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败')
    } finally { setBusy('') }
  }

  return <><UiDialogHost/><main role="alert" className="startup-error">
    <h1>栖间安全模式</h1>
    <p>{reason || '主界面反复打开失败，先在这里把数据护住。'}不要卸载应用或清除数据，聊天和记忆都还在本机。</p>
    {crash && <pre>{new Date(crash.at).toLocaleString('zh-CN', { hour12: false })}{'\n'}{crash.message}</pre>}
    <div className="startup-error-actions">
      <button type="button" onClick={() => { exitSafeMode(localStorage); window.location.reload() }}>正常打开</button>
      <button type="button" disabled={!!busy} onClick={() => void exportBackup()}>{busy === 'export' ? '导出中…' : '导出整体备份'}</button>
      <button type="button" onClick={() => void navigator.clipboard?.writeText('栖间安全模式错误：' + (crash?.message || reason || '') + '\n' + (crash?.stack || '')).catch(() => {})}>复制错误</button>
    </div>
    {native && files.length > 0 && <>
      <p>本机备份与自动备份（{BACKUP_DIR_LABEL}），点恢复覆盖当前数据：</p>
      <div className="startup-error-actions">
        {files.slice(0, 10).map(file => {
          const tier = SNAPSHOT_TIERS.find(item => item.id === snapshotTierFromName(file.name))
          const bundleMode = bundleModeFromName(file.name)
          const label = tier ? tier.label + '快照 ' : bundleMode === 'weekly' ? '每周全量 ' : bundleMode === 'daily' ? '每日增量 ' : bundleMode === 'manual' ? '手动备份 ' : ''
          return <button key={file.name} type="button" disabled={!!busy} onClick={() => void restore(file)}>
            {busy === file.name ? '恢复中…' : '恢复 ' + label + new Date(file.modifiedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}
          </button>
        })}
      </div>
    </>}
    {native && !files.length && <p>本机还没有备份文件，先导出一份整体备份再试正常打开。</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </main></>
}
