// 安全模式自救页：主界面连崩时打开，不加载聊天与大库预热。
// 能做四件事：正常打开、导出整体备份、从本机备份/自动快照恢复、复制错误。
// 恢复走与备份中心相同的校验链（完整性清单 + 恢复前保险），不另开后门。
import { useEffect, useState } from 'react'
import {useFailureNotice} from './useFailureNotice'
import './StartupErrorBoundary.css'
import { isLocalMode } from './apiBase.mjs'
import { backupFutureVersion, localKeysForRestore, parseBackup, backupFileName, BACKUP_DIR_LABEL } from './backups.mjs'
import { attachBackupManifest, verifyBackupManifest } from './backupManifest.mjs'
import { buildBundle, bundleModeFromName, decodeBundle, isCompleteBackupName, isCompleteBundleCategories, mergeCategoryPayloads, parseBundle, runBackupPlan, splitFullPayload } from './backupPlan.mjs'
import { buildBackupPayload, savePreRestoreBackup } from './backupService.mjs'
import { readCurrentRosterLocal, resolveSlimRestore } from './backupPool.mjs'
import { executeBackupRestore, needsRestoredSnapshotSync } from './backupRestore.mjs'
import { applyBackupIndexed } from './backupIndexed.mjs'
import { prepareBackupAttachments } from './backupAttachments.mjs'
import { prepareBackupStorage } from './backupStorage.mjs'
import { prepareBackupMcp } from './backupMcp.mjs'
import { snapshotTierFromName, SNAPSHOT_TIERS } from './autoSnapshot.mjs'
import { exitSafeMode, lastCrash, safeModeState } from './safeMode.mjs'
import { abandonRestoreJournal, restoreJournalStatus } from './restoreWriteGate.mjs'
import { backupFilesAvailable, deleteBackupFile, listBackupFiles, listBackupFilesStrict, nativePoolOps, readBackupFile, saveBackupFile } from './nativeSystem.mjs'
import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import { chooseDialog, confirmDialog } from './uiDialog'
import { vectorStore } from './vectorRecall.mjs'
import { UiDialogHost } from './UiDialogHost'
import './UiDialog.css'

type BackupFile = { name: string; size: number; modifiedAt: number }

function peopleIds(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem('ai-home.assistants') || '[]')
    return Array.isArray(list) ? list.map((item: any) => item?.id).filter((id: any) => typeof id === 'string' && id) : []
  } catch { return [] }
}

// 安全模式只列完整恢复点：每周全量/手动全量/旧快照/整体备份。
// 每日增量只有变化的分类、分项备份只有一部分，列在这里当整体恢复
// 会误伤——它们去备份中心恢复，安全模式不列、不恢复。
function completeFiles(): BackupFile[] {
  return (listBackupFiles() as BackupFile[])
    .filter(file => isCompleteBackupName(file.name))
    .sort((a, b) => Number(b.modifiedAt) - Number(a.modifiedAt))
}

export default function SafeModePage() {
  const [files, setFiles] = useState<BackupFile[]>([])
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useFailureNotice('安全模式')
  // 残留恢复 journal 在安全模式也要有 abandon 出口（scan77 P2）：
  // 主界面连崩进安全模式时普通写入被 journal 禁着，完整恢复又
  // 可能缺段洗不白 journal，不给出口就只能清存储。
  const [journal, setJournal] = useState(() => restoreJournalStatus(localStorage))
  const crash = lastCrash(localStorage)
  const reason = safeModeState(localStorage).reason
  const native = backupFilesAvailable()

  useEffect(() => {
    if (native) setFiles(completeFiles())
  }, [native])

  async function abandonJournal() {
    if (busy || journal.active) return
    const ok = await confirmDialog({
      title: '确认放弃未完成的恢复？',
      message: '上次备份恢复在中途被结束，本机数据可能处于新旧混合状态，普通写入正被拒绝以免继续拼代。\n'
        + '· 推荐：先用下方完整恢复点重新完成一次恢复，成功后禁写自动解除。\n'
        + '· 确认放弃：清除禁写标记，接受当前可能混合的状态继续使用。放弃不会删除任何数据，只解除禁写。',
      confirmLabel: '确认放弃，解除禁写', danger: true,
    })
    if (!ok) return
    try {
      abandonRestoreJournal(localStorage, { acknowledged: true })
      setError('')
      setMessage('已确认放弃未完成的恢复，禁写解除，接受当前数据状态。建议尽快导出一份备份。')
    } catch (err) {
      setError(err instanceof Error ? err.message : '清除恢复标记失败')
    } finally {
      setJournal(restoreJournalStatus(localStorage))
    }
  }

  async function exportBackup() {
    if (busy) return
    setBusy('export'); setError(''); setMessage('')
    try {
      if (native) {
        const result = await runBackupPlan({
          people: peopleIds(), storage: localStorage,
          available: backupFilesAvailable, list: listBackupFilesStrict,
          save: saveBackupFile, read: readBackupFile, remove: deleteBackupFile,
          build: buildBackupPayload, forceMode: 'manual', pool: nativePoolOps(),
        })
        if (!result.saved.length) throw new Error('没有生成已校验的备份')
        setMessage('已保存聊天文字+记忆到 ' + BACKUP_DIR_LABEL + result.saved[0] + '，图片在图片池。')
        setFiles(completeFiles())
      } else {
        const payload = await buildBackupPayload('full', peopleIds())
        delete payload.__mediaDescriptors
        const content = await buildBundle({ mode: 'manual', categories: splitFullPayload(payload), slim: true })
        const name = backupFileName('full')
        const url = URL.createObjectURL(new Blob([content], { type: 'application/json' }))
        const anchor = document.createElement('a')
        anchor.href = url; anchor.download = name; anchor.click()
        URL.revokeObjectURL(url)
        setMessage('已交给浏览器下载：' + name + '。浏览器没有本机图片池，此文件只含文字与部分引用，图片和语音原件未导出。')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '导出失败')
    } finally { setBusy('') }
  }

  async function restore(file: BackupFile) {
    if (busy) return
    if (!isLocalMode()) { setError('服务器模式请正常打开后在备份中心恢复，安全模式只恢复本机数据。'); return }
    if (!isCompleteBackupName(file.name)) { setError('这份不是完整恢复点（每日增量/分项备份），安全模式不恢复；请正常打开后在备份中心恢复。'); return }
    setBusy(file.name); setError(''); setMessage('')
    try {
      const read = readBackupFile(file.name)
      if (!read?.ok) throw new Error(read?.error || '读取备份失败')
      const future = backupFutureVersion(String(read.content || ''))
      if (future) throw new Error('不支持此版本的备份文件：来自更新版本的栖间（备份版本 ' + future + '），请先升级栖间，未修改本机数据')
      const bundle = parseBundle(String(read.content || ''))
      if (bundle && !isCompleteBundleCategories(bundle.categories, bundle.slim === 1))
        throw new Error('这份束文件分类不齐（每日文字），不是完整恢复点，安全模式不恢复；请正常打开后在备份中心恢复本次变化。')
      let payload = bundle
        ? await attachBackupManifest(mergeCategoryPayloads(await decodeBundle(bundle)))
        : parseBackup(String(read.content || ''))
      const integrity = await verifyBackupManifest(payload)
      const slim = payload.data?.slim === 1
      let slimResolved: any = null
      if (slim) {
        // characters 重键可能已 spill 到 IndexedDB，走预热读，
        // 不拿 localStorage 空副本覆盖人物卡。
        const currentLocal = await readCurrentRosterLocal(localStorage)
        slimResolved = await resolveSlimRestore(payload, native ? nativePoolOps() : null, { currentLocal })
        payload = slimResolved.payload
      }
      if (payload.kind !== 'full') throw new Error('安全模式只恢复完整备份，这份是分项备份。')
      const converted = prepareBackupMcp(prepareBackupStorage(payload, 'full', localKeysForRestore(payload, 'full'), true), 'full', true)
      const local = converted.local
      const memoryBackup = local[LEGACY_MEMORY_KEY]
      delete local[LEGACY_MEMORY_KEY]
      const replaceable = !converted.crossMode && payload.data?.albums !== undefined
        && payload.data?.dreaming !== undefined && payload.data?.emotionStates !== undefined
        && payload.data?.indexed !== undefined && (slim || typeof local['ai-home.local.state'] === 'string')
      const message = '用「' + file.name + '」恢复' + (slim ? '全部助手的聊天文字与记忆（设置/模型/世界书/主题不动）' : '全部助手与全局数据') + '？\n'
        + (replaceable
          ? '两种方式：\n· 并集恢复（推荐）：备份内容合并进来，备份之后新建的保留。\n· 回到那一天：' + (slim ? '聊天与记忆回到备份那一天，备份之后新建的聊天/记忆会被删掉，设置/模型/世界书/主题不动。' : '以这份备份为准，备份之后新建的会被删掉。')
          : '这是并集恢复：备份内容合并进来，备份之后新建的保留，不会回到备份那一天的原样；这份旧备份缺的段（相册/梦记等）保持现状。')
        + (slimResolved?.missing?.length ? '\n图片池缺少 ' + slimResolved.missing.length + ' 项：' + slimResolved.missing.slice(0, 10).join('、') + '；缺失图片保留本机现有副本。' : '')
        + '\n已永久销毁的记忆不会复活；旧记忆段会迁入新记忆库。恢复前会先自动存一份当前数据的保险备份。'
      let restoreMode: 'merge' | 'replace' = 'merge'
      if (replaceable) {
        const choice = await chooseDialog({ title: '恢复备份', message, danger: true, choices: [
          { label: '并集恢复', value: 'merge' },
          { label: '回到那一天', value: 'replace', danger: true },
        ] })
        if (choice !== 'merge' && choice !== 'replace') return
        restoreMode = choice
      } else if (!await confirmDialog({ title: '恢复备份', message, confirmLabel: '恢复', danger: true })) return
      await savePreRestoreBackup(peopleIds(), { scope: slim ? 'slim' : 'full' })
      const prepared = await prepareBackupAttachments('full', payload.data?.indexed, converted.server, true)
      await executeBackupRestore({
        storage: localStorage,
        local,
        mode: restoreMode,
        // 段落齐全的整份恢复才清残留 journal；旧备份缺段=partial 不洗白。
        restoreScope: replaceable ? 'full' : 'partial',
        slim,
        keepAlbumKeys: slimResolved?.keepAlbumKeys || [],
        clearVectors: restoreMode === 'replace' ? () => vectorStore().clearAll() : undefined,
        markPending: needsRestoredSnapshotSync(local, 'full', true, converted.crossMode),
        memoryBackup,
        serverMemory: converted.server.memory,
        memoryTombstones: payload.data?.memoryTombstones,
        dreamBackup: payload.data?.dreaming,
        emotionBackup: payload.data?.emotionStates,
        albumBackup: payload.data?.albums,
        useIndexedChats: true,
        applyIndexed: () => applyBackupIndexed('full', prepared.indexed, undefined, { replace: restoreMode === 'replace', keepAttachmentIds: slimResolved?.keepAttachmentIds || [] }),
        syncServer: async () => {},
      })
      setMessage('已恢复' + (integrity.verified ? '（完整性清单校验通过）' : '（旧备份无清单，未校验）') + (slimResolved?.missing?.length ? '；图片池缺 ' + slimResolved.missing.length + ' 项，文字已恢复' : '') + '，正在正常打开…')
      exitSafeMode(localStorage)
      window.setTimeout(() => window.location.reload(), 800)
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败')
    } finally { setBusy(''); setJournal(restoreJournalStatus(localStorage)) }
  }

  return <><UiDialogHost/><main role="alert" className="startup-error">
    <h1>栖间安全模式</h1>
    <p>{reason || '主界面反复打开失败，先在这里把数据护住。'}不要卸载应用或清除数据，聊天和记忆都还在本机。</p>
    {crash && <pre>{new Date(crash.at).toLocaleString('zh-CN', { hour12: false })}{'\n'}{crash.message}</pre>}
    {journal.leftover && <>
      <p role="alert">上次备份恢复未完成，本机数据可能处于新旧混合状态，普通写入正被拒绝。重新完成一次完整恢复可自动解除；也可以确认放弃、接受当前状态解除禁写。</p>
      <div className="startup-error-actions">
        <button type="button" disabled={!!busy || journal.active} onClick={() => void abandonJournal()}>
          {journal.active ? '恢复进行中…' : '确认放弃恢复，解除禁写'}
        </button>
      </div>
    </>}
    <div className="startup-error-actions">
      <button type="button" onClick={() => { exitSafeMode(localStorage); window.location.reload() }}>正常打开</button>
      <button type="button" disabled={!!busy} onClick={() => void exportBackup()}>{busy === 'export' ? '导出中…' : '导出聊天+记忆备份'}</button>
      <button type="button" onClick={() => void navigator.clipboard?.writeText('栖间安全模式错误：' + (crash?.message || reason || '') + '\n' + (crash?.stack || '')).catch(() => {})}>复制错误</button>
    </div>
    {native && files.length > 0 && <>
      <p>完整恢复点（{BACKUP_DIR_LABEL}），点恢复全部数据。每日增量与分项备份不在这里列，请正常打开后在备份中心恢复：</p>
      <div className="startup-error-actions">
        {files.slice(0, 10).map(file => {
          const tier = SNAPSHOT_TIERS.find(item => item.id === snapshotTierFromName(file.name))
          const bundleMode = bundleModeFromName(file.name)
          const label = tier ? tier.label + '快照 ' : bundleMode === 'weekly' ? '每周全量 ' : bundleMode === 'manual' ? '手动全量 ' : '整体备份 '
          return <button key={file.name} type="button" disabled={!!busy} onClick={() => void restore(file)}>
            {busy === file.name ? '恢复中…' : '恢复 ' + label + new Date(file.modifiedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })}
          </button>
        })}
      </div>
    </>}
    {native && !files.length && <p>本机还没有完整恢复点（每日增量不算），先导出一份整体备份再试正常打开。</p>}
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
  </main></>
}
