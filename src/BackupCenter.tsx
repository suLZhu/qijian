import { LEGACY_MEMORY_KEY } from './memoryDatabase.mjs'
import {useFailureNotice,recordFailure} from './useFailureNotice'
// 分类备份与恢复：模型 / 记忆 / 聊天 / 整体。
// 固定保存到手机「下载/栖间/」：有原生桥用 MediaStore，浏览器环境退回普通下载。
import { useEffect, useRef, useState } from 'react'
import './BackupCenter.css'
import {SoftSelect} from './SoftSelect'
import { apiFetch, isLocalMode } from './apiBase.mjs'
import { listLocalAttachmentDescriptors } from './localBackend.mjs'
import { applyBackupIndexed } from './backupIndexed.mjs'
import { isAssistantBackupKind, scopeAssistantBackup } from './backupAssistant.mjs'
import { buildBackupPayload, savePreRestoreBackup } from './backupService.mjs'
import { collectPoolReferencedHashes, legacySecretBackupNames, poolOrphanPlan, inspectPoolReferences, beginBackupOperation, readPoolKnownIndex, syncSlimPayloadMedia, readCurrentRosterLocal, resolveSlimRestore } from './backupPool.mjs'
import { countImportedThemePacks, restoreSelfCheck, settingsRestoreNotices } from './backupSlim.mjs'
import { appLockStatus } from './appLock.mjs'
import { recordUserNotice } from './safeMode.mjs'
import { centralSet } from './centralWriteGate.mjs'
import { attachBackupManifest, verifyBackupManifest } from './backupManifest.mjs'
import {
  LEGACY_BACKUP_CATEGORIES, backupOccupancy, bundleIndexEntry, bundleModeFromName, bundleRestoreLabel, categoryLabel, categoryOfLocalKey,
  cropSnapshotToCategory, decodeBundle, decodeBundleCategory, formatBytes, mergeCategoryPayloads, parseBundle,
  readBackupPlanState, readBundleIndex, runBackupPlan, saveVerifiedBackupFile, insuranceFiles, verifiedInsurancePrune, writeBackupPlanState, writeBundleIndex,
} from './backupPlan.mjs'
import { executeBackupRestore, needsRestoredSnapshotSync } from './backupRestore.mjs'
import { abandonRestoreJournal, restoreJournalStatus } from './restoreWriteGate.mjs'
import { prepareBackupAttachments } from './backupAttachments.mjs'
import { prepareBackupStorage } from './backupStorage.mjs'
import { prepareBackupMcp } from './backupMcp.mjs'
import { chooseDialog, confirmDialog } from './uiDialog'
import { vectorStore } from './vectorRecall.mjs'
import {centralWriteError} from './centralWriteGate.mjs'
import {
  BACKUP_DIR_LABEL, BACKUP_KINDS, backupKind, backupFileName, kindFromFileName,
  backupFutureVersion, localKeysForRestore, parseBackup, summarizeBackup,
} from './backups.mjs'
import { backupFilesAvailable, deleteBackupFile, deletePoolFile, listBackupFilesStrict, listPoolFilesStrict, nativePoolOps, poolFilesAvailable, readBackupFile, saveBackupFile } from './nativeSystem.mjs'
import { syncVendorProfiles, type Vendor } from './vendors.mjs'
import { parseKelivoModelConfigs, kelivoConfigsToVendors, kelivoImportSummary } from './kelivoImport.mjs'
import type { ModelProfile } from './resourceBindings.mjs'
import { IconTrash, QjChevron } from './icons'
import { OPERIT_MAX_FILE_BYTES, importOperitMemories, parseOperitExport, protectOperitChats, type OperitChat, type OperitPreview, type OperitResult } from './operitImport.mjs'

type ImportPreview = {name:string; data:OperitPreview; native?:never} | {name:string; data?:never; native:any}

type BackupFile = { name: string; size: number; modifiedAt: number }

function formatSize(bytes: number): string {
  const n = Number(bytes) || 0
  if (n >= 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB'
  if (n >= 1024) return Math.round(n / 1024) + ' KB'
  return n + ' B'
}

function formatDate(timestamp: number): string {
  const date = new Date(Number(timestamp) || 0)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function BackupCenter({ people, assistants, onImportChats, vendors, setVendors, setModelProfiles }: {
  assistants: Array<{id:string; name:string}>
  onImportChats: (person:string, chats:OperitChat[]) => OperitResult|Promise<OperitResult>
  people: string[]
  vendors: Vendor[]
  setVendors: React.Dispatch<React.SetStateAction<Vendor[]>>
  setModelProfiles: React.Dispatch<React.SetStateAction<ModelProfile[]>>
}) {
  const [files, setFiles] = useState<BackupFile[]>([])
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useFailureNotice('备份')
  const [operit, setOperit] = useState<ImportPreview | null>(null)
  const [backupAssistantId, setBackupAssistantId] = useState('')
  const backupAssistant = assistants.find(assistant => assistant.id === backupAssistantId)
  const [planEnabled, setPlanEnabled] = useState(() => readBackupPlanState(localStorage).enabled)
  const [planError, setPlanError] = useState(() => readBackupPlanState(localStorage).lastError)
  const [bundleIndex, setBundleIndex] = useState<any[]>(() => readBundleIndex(localStorage))
  const [operitAssistant, setOperitAssistant] = useState('')
  const [operitPrivate, setOperitPrivate] = useState(true)
  const [showAllBundles, setShowAllBundles] = useState(false)
  const [showAllFiles, setShowAllFiles] = useState(false)
  const [poolFiles, setPoolFiles] = useState<any[]>([])
  const poolCheckGeneration = useRef(0)
  const [poolCheck, setPoolCheck] = useState<any>(null)
  const [planState, setPlanState] = useState<any>(() => readBackupPlanState(localStorage))
  const [directoryError, setDirectoryError] = useState('')
  const [poolError, setPoolError] = useState('')
  const [listing, setListing] = useState(() => backupFilesAvailable())
  // 残留恢复 journal 出口（rescan P1-C）：上次恢复中途被结束时
  // 普通写入被禁防拼代；这里明示状态并给「确认放弃」人工出口，
  // 错误文案说的「在备份中心确认放弃」必须真有路可走。
  const [journal, setJournal] = useState(() => restoreJournalStatus(localStorage))
  const refreshJournal = () => { if (mounted.current) setJournal(restoreJournalStatus(localStorage)) }
  const operitBusy = useRef(false)
  const operitFile = useRef<HTMLInputElement>(null)
  const mounted = useRef(true)

  const native = backupFilesAvailable()

  async function refreshFiles() {
    refreshJournal()
    if (!native) return
    const generation = ++poolCheckGeneration.current
    setPoolCheck(null)
    setListing(true)
    setDirectoryError('')
    setPoolError('')
    // Paint the page before the synchronous Android metadata bridge. Never
    // transfer any backup body to the WebView just to show a directory.
    await new Promise<void>(resolve => window.setTimeout(resolve, 32))
    if (!mounted.current || generation !== poolCheckGeneration.current) return
    setPlanError(readBackupPlanState(localStorage).lastError)
    setPlanState(readBackupPlanState(localStorage))
    try {
      const list = listBackupFilesStrict() as BackupFile[]
      const sorted = list.slice().sort((a, b) => Number(b.modifiedAt) - Number(a.modifiedAt))
      setFiles(sorted)
      const names = new Set(list.map(file => file.name))
      const index = readBundleIndex(localStorage).filter((entry: any) => names.has(entry.name))
      for (const file of sorted) {
        if (bundleModeFromName(file.name) && !index.some((entry: any) => entry.name === file.name)) {
          const stamp = /(\d{4}-\d{2}-\d{2})/.exec(file.name)
          index.push({ name: file.name, date: stamp ? stamp[1] : '', mode: bundleModeFromName(file.name), createdAt: '', categories: {}, categoriesUnknown: true })
        }
      }
      setBundleIndex(index.sort((a: any, b: any) => String(b.createdAt || b.date).localeCompare(String(a.createdAt || a.date))))
    } catch (error) {
      setDirectoryError(error instanceof Error ? error.message : '备份目录读取失败')
    }
    // Pool metadata once; bytes and hashes are checked only by an explicit
    // check, actual backup, or restore. A list is never evidence of integrity.
    await new Promise<void>(resolve => window.setTimeout(resolve, 16))
    if (!mounted.current || generation !== poolCheckGeneration.current) return
    if (poolFilesAvailable()) {
      try { setPoolFiles(listPoolFilesStrict()) }
      catch (error) { setPoolError(error instanceof Error ? error.message : '图片池目录读取失败') }
    }
    setListing(false)
  }

  async function inspectBundle(entry: any, checkPool = false) {
    if (busy || listing) return
    setBusy('bundle-inspect')
    setError('')
    setMessage('')
    const generation = poolCheckGeneration.current
    try {
      // Give the progress label a chance to paint before explicit disk work.
      await new Promise<void>(resolve => window.setTimeout(resolve, 32))
      if (!mounted.current || generation !== poolCheckGeneration.current) return
      const read = readBackupFile(entry.name)
      const bundle = read?.ok ? parseBundle(String(read.content || '')) : null
      if (!bundle) throw new Error(read?.error || '无法读取分类备份')
      const metadata = bundleIndexEntry(entry.name, bundle)
      if (checkPool) {
        const payload = mergeCategoryPayloads(await decodeBundle(bundle))
        const check = await inspectPoolReferences(payload.data, nativePoolOps(), { includeIndex: true })
        if (mounted.current && generation === poolCheckGeneration.current) setPoolCheck({ at: Date.now(), ...check })
      }
      if (mounted.current && generation === poolCheckGeneration.current) {
        setBundleIndex(old => old.map(item => item.name === entry.name ? metadata : item))
        setMessage(checkPool ? '图片池校验已完成' : '已读取分类信息，恢复前仍会校验备份。')
      }
    } catch (error) {
      if (mounted.current) setError(error instanceof Error ? error.message : '检查备份失败')
    } finally { if (mounted.current) setBusy('') }
  }

  useEffect(() => {
    mounted.current = true
    // journal 横幅开页刷新（scan77 P2）：页面常驻挂载时恢复失败/
    // 残留 journal 可能在别处出现，只靠初始 state 横幅不出现、
    // abandon 出口找不到。挂载与回到前台都重读 journal 状态。
    refreshJournal()
    void refreshFiles()
    const onVisible = () => { if (!document.hidden) refreshJournal() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    return () => {
      mounted.current = false
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  async function createBackup(kindId: string) {
    if (busy) return
    const kind = backupKind(kindId)
    if (!kind) return
    const release = beginBackupOperation(localStorage)
    if (!release) { setError('另有备份或清理正在进行，请稍后重试'); return }
    setBusy(kindId)
    setError('')
    setMessage('')
    try {
      const scoped = isAssistantBackupKind(kindId)
      if (scoped && !backupAssistant) throw new Error('请先在「分项备份」里选择助手')
      const payload = await buildBackupPayload(kindId, people, {assistant:scoped ? backupAssistant : undefined})
      // 图片先入池、包里只留引用；池不可用整轮中止明示，不出假完整包。
      if (native) await syncSlimPayloadMedia(payload, nativePoolOps(), { storage: localStorage })
      else delete payload.__mediaDescriptors
      const content = JSON.stringify(payload) // 紧凑序列化：瘦包只有文字+引用
      const ownerLabel = backupAssistant?.name.replace(/[^\p{L}\p{N}_]/gu,'_').slice(0,28) || backupAssistant?.id
      const name = scoped ? backupFileName(kindId).replace(/\.json$/, () => '-' + ownerLabel + '.json') : backupFileName(kindId)
      if (native) {
        // 异名写入 + 读回校验（可解析+完整性清单），失败不动旧份。
        const savedName = await saveVerifiedBackupFile({
          name, content, list: listBackupFilesStrict, save: saveBackupFile,
          read: readBackupFile, remove: deleteBackupFile,
          validate: async (text: string) => { const parsed = parseBackup(text); if (parsed?.manifest) await verifyBackupManifest(parsed) },
        })
        setMessage('已保存到 ' + BACKUP_DIR_LABEL + savedName)
        await refreshFiles()
      } else {
        const blob = new Blob([content], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const anchor = document.createElement('a')
        anchor.href = url
        anchor.download = name
        anchor.click()
        URL.revokeObjectURL(url)
        setMessage('当前环境没有本机目录桥，已交给浏览器下载：' + name + '。注意：浏览器没有本机图片池，这个文件只含文字与部分引用，图片和语音原件未导出。')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '备份失败')
    } finally {
      release()
      setBusy('')
    }
  }

  async function applyRestore(payload: any, kindId: string, sourceName: string, assistant = backupAssistant, opts: { label?: string; categoryId?: string; allAssistants?: boolean; completeBundle?: boolean } = {}) {
    const kind = backupKind(kindId)
    if (!kind) throw new Error('未知的恢复类型')
    const scoped = isAssistantBackupKind(kindId)
    if (scoped && !assistant) throw new Error('请先在「分项备份」里选择助手，再恢复聊天或记忆')
    // 完整性清单在裁剪前校验原文件（裁剪后 payload 无清单，不能假装未确认）。
    const integrity = await verifyBackupManifest(payload)
    if (scoped && assistant) payload = scopeAssistantBackup(payload,kindId,assistant.id,{name:assistant.name})
    else if (Object.hasOwn(payload,'assistant')) throw new Error('这是一份按助手备份的文件，请使用对应的分项恢复')
    const target = scoped ? assistant : undefined
    const restoreLocalMode = isLocalMode()
    // 瘦包先从图片池解析引用（缺图列清单、文字照常恢复，拍板G）
    const slim = payload.data?.slim === 1
    let slimResolved: any = null
    if (slim) {
      if (!restoreLocalMode) throw new Error('瘦身备份的图片在图片池里，服务器模式恢复不支持；请在本机模式恢复')
      // characters 是重键可能已 spill 到 IndexedDB，直读
      // localStorage 会把人物卡当空覆盖掉——走预热+重键缓存。
      const currentLocal = await readCurrentRosterLocal(localStorage)
      slimResolved = await resolveSlimRestore(payload, native ? nativePoolOps() : null, { currentLocal })
      payload = slimResolved.payload
    }
    const converted = prepareBackupMcp(prepareBackupStorage(payload, kindId, localKeysForRestore(payload, kindId), restoreLocalMode), kindId, restoreLocalMode)
    // 按助手裁剪出的快照分片/记忆镜像/画像键不在分项 kind 键表里，
    // 显式带回（已只含本人），恢复侧字段级合并，不串代另一位。
    if (target) {
      for (const key of ['ai-home.local.state', 'ai-home.memory', 'ai-home.memoryEntries', 'ai-home.profileTraits.' + target.id, 'ai-home.memoryCore.' + target.id, 'ai-home.nightDream.' + target.id])
        if (typeof payload.data?.local?.[key] === 'string') converted.local[key] = payload.data.local[key]
    }
    // 单类恢复：跨模式转换可能合成别类的键/段，写回前按分类再裁一遍，
    // 保证点「聊天」格绝不顺手覆盖记忆/设置/世界书。快照键按字段裁
    // （旧束整包快照在「设置」格里，聊天/记忆字段同样不顺带）。
    if (opts.categoryId) {
      const serverFields: Record<string, string[]> = { chat: ['attachments'], memory: ['memory'], settings: ['keys', 'records'], world: ['mcp'] }
      for (const key of Object.keys(converted.local)) {
        if (key === 'ai-home.local.state') {
          const cropped = cropSnapshotToCategory(converted.local[key], opts.categoryId)
          if (cropped === '{}') delete converted.local[key]; else converted.local[key] = cropped
        } else if (!['ai-home.assistants', 'ai-home.characters', 'ai-home.userSettings'].includes(key) && categoryOfLocalKey(key, slim) !== opts.categoryId) delete converted.local[key]
      }
      for (const field of Object.keys(converted.server)) if (!(serverFields[opts.categoryId] || []).includes(field)) delete converted.server[field]
    }
    const local = converted.local
    const memoryBackup = restoreLocalMode ? local[LEGACY_MEMORY_KEY] : undefined
    delete local[LEGACY_MEMORY_KEY]
    if (restoreLocalMode && converted.crossMode && converted.server.records !== undefined) {
      const records = converted.server.records
      if (records?.version !== 1 || !records.tables || ['scheduled_tasks'].some(key => !Array.isArray(records.tables[key]))) throw new Error('服务器记录备份数据无效')
      if (Object.values(records.tables).some((rows: any) => rows.length)) throw new Error('此备份包含服务器任务，本机模式尚不支持迁移；请在服务器模式恢复')
    }
    const summary = summarizeBackup(payload)
    const albumCount = Array.isArray(payload.data?.albums?.rows) ? payload.data.albums.rows.length : 0
    const details = [
      Object.keys(local).length ? Object.keys(local).length + ' 项本地设置' : '',
      summary.memoryCount ? summary.memoryCount + ' 条记忆' : '',
      albumCount ? albumCount + ' 张相册照片' : '',
      slim ? '不含 Key，模型/世界书/MCP 不在包里（换手机需重填）' : summary.apiKeys ? '含旧供应商 Key/MCP 令牌（旧包）' + summary.apiKeys + ' 把' : '',
      slimResolved?.missing?.length ? '图片池缺 ' + slimResolved.missing.length + ' 项（文字照常恢复）：' + slimResolved.missing.slice(0, 6).join('、') : '',
      integrity.verified ? '完整性清单校验通过' : '未确认（旧备份无完整性清单，未校验）',
    ].filter(Boolean).join(' · ') || '空内容'
    // 完整恢复语义：整份本机备份且段落齐全时给选择——并集（备份后
    // 新建保留）或回到那一天（备份里没有的删掉）。段落不齐的旧备份
    // 只能并集并明示缺段不动；服务器模式同样只并集明示。
    const wholeRestore = kindId === 'full' && !opts.categoryId
    const replaceable = wholeRestore && opts.completeBundle !== false && restoreLocalMode && !converted.crossMode
      && payload.data?.albums !== undefined && payload.data?.dreaming !== undefined
      && payload.data?.emotionStates !== undefined && payload.data?.indexed !== undefined
      && (slim || typeof local['ai-home.local.state'] === 'string')
    // journal scope 显式传参（rescan P1-C）：只有段落齐全的整份
    // 恢复才算 full、成功后清残留 journal；每日增量束（只有变化
    // 分类）、分类/按助手/分项、段落不齐的旧备份、跨模式一律
    // partial，恢复成功也不洗白当初拼代的 journal。
    const restoreScope: 'full' | 'partial' = replaceable ? 'full' : 'partial'
    const journalLeftover = restoreJournalStatus(localStorage).leftover
    const scopeLine = target
      ? '只恢复「' + target.name + '」一位助手，其他助手不受影响。'
      : opts.allAssistants ? '恢复全部助手的这一类数据。'
      : opts.categoryId ? '这一类是全局数据，不分助手。'
      : slim ? '恢复全部助手的聊天文字与记忆和设置小件（工具/通知开关、定位城市，本机设过的优先）；模型/世界书/主题包不动。' : '恢复全部助手与全局数据。'
    const semanticsLine = replaceable
      ? '两种方式：\n· 并集恢复（推荐）：备份内容合并进来，备份之后新建的聊天/记忆/照片保留。\n· 回到那一天：' + (slim ? '聊天与记忆回到备份那一天（备份之后新建的聊天/记忆会被删掉），设置小件回到备份那天（旧包没带的保住本机），模型/世界书/主题包不动。' : '以这份备份为准，备份之后新建的内容会被删掉。') + '已永久销毁的记忆两种方式都不会复活；旧记忆段会迁入新记忆库。'
      : wholeRestore
        ? '这是并集恢复：备份内容合并进来，备份之后新建的内容保留，不会回到备份那一天的原样。'
          + (opts.completeBundle === false ? '这份文件只有变化的分类，未包含的分类保持现状。'
            : restoreLocalMode ? '这份备份段落不齐（旧备份可能没有相册/梦记等段），缺的段保持现状不动。' : '服务器段同样合并写回。')
          + '已永久销毁的记忆不会复活；旧记忆段会迁入新记忆库。'
        : (kindId === 'chat' && target ? '会替换这位助手当前的聊天记录。' : '这一类按并集恢复，备份之后新建的内容保留，其他分类保持现状。')
    const message = '从「' + sourceName + '」恢复' + (opts.label || kind.label) + '？\n'
      + scopeLine + '\n' + semanticsLine + '\n包含：' + details
      + (journalLeftover
        ? (restoreScope === 'full'
          ? '\n上次恢复未完成留下的禁写标记，会在这次完整恢复成功后解除。'
          : '\n注意：上次恢复未完成、普通写入正被禁写防拼代。这次不是段落齐全的完整恢复，成功后禁写标记仍保留；要解除请完成一次完整恢复，或在本页上方确认放弃。')
        : '')
      + (['ai-home.fishpond.v1','ai-home.gameTravel.v1','ai-home.gameQuestions.v1','ai-home.gameSnacks.v1'].some(key=>typeof local[key]==='string')
        ? '\n注意：这份备份包含游戏存档（鱼塘/旅行/五十问/零食铺），恢复会把游戏进度回到备份时的样子，备份之后玩的进度会被覆盖。'
        : replaceable ? '\n注意：这份备份里没有游戏存档；若选「回到那一天」，当前游戏进度（鱼塘/旅行/五十问/零食铺）会被清掉，并集恢复则保留。' : '')
      + (converted.crossMode ? '\n跨模式恢复会保留当前连接模式，并迁移记忆、图片和 MCP 配置。' : '')
      + (native ? '\n恢复前会先自动存一份当前数据的保险备份。' : '\n当前环境无法存恢复前保险备份，请确认已有手动备份。')
    let restoreMode: 'merge' | 'replace' = 'merge'
    if (replaceable) {
      const choice = await chooseDialog({
        title: '恢复' + (opts.label || kind.label), message, danger: true,
        choices: [
          { label: '并集恢复', value: 'merge' },
          { label: '回到那一天', value: 'replace', danger: true },
        ],
      })
      if (choice !== 'merge' && choice !== 'replace') return
      restoreMode = choice
    } else {
      const ok = await confirmDialog({
        title: '恢复' + (opts.label || kind.label), message,
        confirmLabel: '恢复', danger: true,
      })
      if (!ok) return
    }
    if (isLocalMode() !== restoreLocalMode) throw new Error('连接模式已变化，请重新选择备份')
    try {
      sessionStorage.setItem('ai-home.afterRestorePage', 'settings')
      sessionStorage.setItem('ai-home.afterRestoreSection', 'data')
    } catch { /* sessionStorage 不可用时仍可正常恢复，只是回到默认页 */ }
    if (native) await savePreRestoreBackup(people, {
      scope: slim || opts.categoryId === 'chat' || opts.categoryId === 'memory' || kindId === 'chat' || kindId === 'memory' ? 'slim' : 'full',
    })
    // 分类恢复时 indexed 段同样按类裁：附件归聊天、主题素材归设置。
    const indexedForRestore = opts.categoryId === 'chat'
      ? (payload.data?.indexed?.attachments !== undefined ? { attachments: payload.data.indexed.attachments } : undefined)
      : opts.categoryId === 'settings'
        ? (payload.data?.indexed?.customAssets !== undefined ? { customAssets: payload.data.indexed.customAssets } : undefined)
        : opts.categoryId ? undefined : payload.data?.indexed
    const prepared = await prepareBackupAttachments(kindId, indexedForRestore, converted.server, restoreLocalMode)
    const memoryCategory = !opts.categoryId || opts.categoryId === 'memory'
    await executeBackupRestore({
      storage: localStorage,
      local,
      mode: restoreMode,
      restoreScope,
      slim,
      keepAlbumKeys: slimResolved?.keepAlbumKeys || [],
      snapshotMerge: !!opts.categoryId || scoped || opts.completeBundle === false,
      clearVectors: restoreMode === 'replace' ? () => vectorStore().clearAll() : undefined,
      markPending: needsRestoredSnapshotSync(local, kindId, restoreLocalMode, converted.crossMode),
      memoryBackup,
      serverMemory: restoreLocalMode && memoryCategory ? converted.server.memory : undefined,
      memoryTombstones: restoreLocalMode && kind.serverMemory && memoryCategory ? payload.data?.memoryTombstones : undefined,
      dreamBackup: restoreLocalMode && kind.serverMemory && memoryCategory ? payload.data?.dreaming : undefined,
      emotionBackup: restoreLocalMode && kind.serverMemory && memoryCategory ? payload.data?.emotionStates : undefined,
      albumBackup: (kindId === 'full' || kindId === 'memory') && memoryCategory ? payload.data?.albums : undefined,
      chatAssistant:kindId === 'chat' ? target?.id : undefined,
      useIndexedChats:restoreLocalMode && (kindId==='chat'||kindId==='full'),
      applyIndexed: () => applyBackupIndexed(kindId, prepared.indexed, undefined, {preserveExisting:!!target, replace: restoreMode === 'replace', keepAttachmentIds: slimResolved?.keepAttachmentIds || []}),
      syncServer: async () => {
        if (restoreLocalMode) return
        const server = converted.server
        const keys = kind.serverKeys ? server.keys : undefined
        const memory = kind.serverMemory ? server.memory : undefined
        const mcp = kind.serverMcp ? server.mcp : undefined
        const records = kindId === 'full' ? server.records : undefined
        const attachments = prepared.serverAttachments
        if (attachments !== undefined) {
          const capability = await apiFetch('/api/backups/attachments', {credentials:'include'})
          const data = await capability.json().catch(() => ({}))
          if (!capability.ok || data.version !== 1) throw new Error('服务器不支持附件恢复，请更新服务器')
        }
        if (mcp !== undefined) {
          const capability = await apiFetch('/api/backups/mcp', {credentials:'include'})
          const data = await capability.json().catch(() => ({}))
          if (!capability.ok || data.version !== 1) throw new Error('服务器不支持 MCP 恢复，请更新服务器')
        }
        if (records !== undefined) {
          const capability = await apiFetch('/api/backups/records', {credentials:'include'})
          const data = await capability.json().catch(() => ({}))
          if (!capability.ok || data.version !== 1) throw new Error('服务器不支持任务恢复，请更新服务器')
        }
        if (keys !== undefined || memory !== undefined || attachments !== undefined || mcp !== undefined || records !== undefined) {
          let response: Response
          try {
            response = await apiFetch('/api/backups/restore', {
              method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ keys, memory, attachments, mcp, records }),
            })
          } catch { throw new Error('服务器恢复结果未确认，服务器可能已更改，请检查；本机数据将回滚') }
          const result = await response.json().catch(() => ({}))
          if (!response.ok || (attachments !== undefined && result.attachmentsRestored !== attachments.length) || (mcp !== undefined && result.mcpRestored !== mcp.services.length) || (records !== undefined && result.recordsRestored !== Object.values(records.tables).reduce((n: number, rows: any) => n + rows.length, 0))) throw new Error('服务器恢复未确认，请检查服务器状态；本机数据已回滚')
        }
      },
    })
    try {
      sessionStorage.setItem('ai-home.afterRestorePage', 'settings')
      sessionStorage.setItem('ai-home.afterRestoreSection', 'data')
    } catch { /* sessionStorage 不可用时仍可正常恢复，只是回到默认页 */ }
    const check = restoreSelfCheck(local)
    // 主题包/PIN 明示：包本体不进备份，恢复后说清没跟过来几个、
    // PIN 需重设（只读本机计数与 PIN 有无，不碰主题包逻辑）。
    const settingsNotices = slim ? settingsRestoreNotices(payload.data?.settingsMeta, {
      localThemePackCount: countImportedThemePacks(localStorage),
      localHasPin: appLockStatus()?.hasPin === true,
    }) : []
    const checkLine = '本次恢复内容：' + check.conversations + ' 个会话、' + check.messages + ' 条消息、' + check.memoryRecords + ' 条记忆'
      + (slimResolved?.missing?.length ? '；图片池缺 ' + slimResolved.missing.length + ' 项：' + slimResolved.missing.slice(0, 10).join('、') : slim ? '；图片池引用齐全' : '')
      + (settingsNotices.length ? '；' + settingsNotices.join('；') : '')
    recordUserNotice(checkLine, '备份恢复')
    try { centralSet(localStorage, 'qijian.lastRestoreCheck.v1', JSON.stringify({ at: Date.now(), line: checkLine }), { bypass: 'diagnostic' }) } catch { /* 诊断已记 */ }
    setMessage('已恢复' + (opts.label || kind.label) + '。' + checkLine + '，正在刷新…')
    window.setTimeout(() => location.reload(), 800)
  }

  async function importKelivoConfigs(configs: any[], sourceName: string) {
    // 三窗口写闸（scan77 P1-3）：恢复进行中/待刷新/残留 journal
    // 期间供应商写不进盘，只改界面状态是假成功，拒绝明示。
    if (centralWriteError(localStorage))
      throw new Error('备份恢复未结束，模型配置导入已被拒绝以免拼代；请先重新完成完整恢复或确认放弃。')
    const converted = kelivoConfigsToVendors(configs, vendors)
    if (!converted.length) throw new Error('这个文件里没有可导入的供应商（需要接口地址、Key 或模型名）')
    const summary = kelivoImportSummary(converted)
    const ok = await confirmDialog({
      title: '导入 Kelivo 模型配置',
      message: '识别到 ' + configs.length + ' 条配置，可导入 ' + summary.vendors + ' 个供应商、' + summary.models + ' 个模型。\n'
        + '文件：' + sourceName + '\n'
        + 'API Key 会一起保存到这台设备；导入后到「设置 → 供应商」查看，聊天模型面板里可以直接选。',
      confirmLabel: '导入',
    })
    if (!ok) return
    // 确认框等待期间恢复可能开始：落状态前复查写闸。
    if (centralWriteError(localStorage))
      throw new Error('备份恢复未结束，模型配置导入已被拒绝以免拼代；请先重新完成完整恢复或确认放弃。')
    const next = [...vendors, ...converted]
    setVendors(next)
    setModelProfiles(old => syncVendorProfiles(next, old))
    setMessage('已导入 ' + summary.vendors + ' 个供应商、' + summary.models + ' 个模型。到「供应商」或聊天模型面板选用即可。')
  }

  // 束分项恢复：聊天/记忆必须先选一位助手或明说全部，绝不默认覆盖
  // 全部助手；设置/世界书是全局数据，确认框明示。
  async function applyBundleCategory(payload: any, categoryId: string, sourceName: string) {
    const label = categoryLabel(categoryId)
    if (categoryId === 'chat' || categoryId === 'memory') {
      const choice = await chooseDialog({
        title: '恢复「' + label + '」恢复谁的？',
        message: '这份分类备份里有全部助手的' + label + '。选一位只恢复他/她，其他助手不受影响；选「全部助手」则全部恢复。',
        choices: [
          ...assistants.map(assistant => ({ label: assistant.name, value: assistant.id })),
          { label: '全部助手', value: '__all__', danger: true },
        ],
      })
      if (choice === '__all__') {
        await applyRestore(payload, 'full', sourceName, undefined, { label, categoryId, allAssistants: true })
      } else {
        const assistant = assistants.find(item => item.id === choice)
        if (!assistant) return
        await applyRestore(payload, categoryId, sourceName, assistant, { label, categoryId })
      }
      return
    }
    await applyRestore(payload, 'full', sourceName, undefined, { label, categoryId })
  }

  async function handleRestoreText(text: string, kindId: string, sourceName: string) {
    const future = backupFutureVersion(text)
    if (future) throw new Error('不支持此版本的备份文件：来自更新版本的栖间（备份版本 ' + future + '），请先升级栖间，未修改本机数据')
    const bundle = parseBundle(text)
    if (bundle) {
      // 新束文件：分项入口选的只恢复对应分类，整体入口恢复束内全部分类。
      const categoryByKind: Record<string, string> = { chat: 'chat', memory: 'memory', models: 'settings', world: 'world', mcp: 'world' }
      const categoryId = categoryByKind[kindId]
      if (categoryId && !bundle.categories[categoryId])
        throw new Error(bundle.slim === 1
          ? '这是瘦身备份，只有聊天文字与记忆，没有「' + categoryLabel(categoryId) + '」；模型/世界书/MCP 不备，换手机重填'
          : '这份备份里没有「' + categoryLabel(categoryId) + '」')
      if (categoryId) {
        const payload = await decodeBundleCategory(bundle, categoryId)
        await applyBundleCategory(payload, categoryId, sourceName)
      } else {
        const merged = mergeCategoryPayloads(await decodeBundle(bundle))
        await attachBackupManifest(merged)
        const complete = bundleRestoreLabel(bundle.categories, bundle.slim === 1) === '全部'
        await applyRestore(merged, 'full', sourceName, undefined, { label: complete ? '全部（完整恢复）' : '恢复本次变化（仅这份文件里有变化的分类，其他保持现状）', completeBundle: complete })
      }
      return
    }
    try {
      const payload = parseBackup(text)
      await applyRestore(payload, kindId || payload.kind, sourceName)
      return
    } catch (err) {
      // 不是栖间的备份：尝试识别 Kelivo / 同类客户端的模型配置数组。
      const configs = parseKelivoModelConfigs(text)
      if (configs) { await importKelivoConfigs(configs, sourceName); return }
      throw err
    }
  }

  async function restoreFromText(text: string, kindId: string, sourceName: string) {
    if (busy) return
    setBusy(kindId)
    setError('')
    setMessage('')
    try {
      await handleRestoreText(text, kindId, sourceName)
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败')
    } finally {
      setBusy('')
      refreshJournal()
    }
  }

  async function restoreFromFile(input: HTMLInputElement, kindId: string) {
    const file = input.files && input.files[0]
    if (!file) return
    try { await restoreFromText(await file.text(), kindId, file.name) }
    finally { input.value = '' }
  }

  async function restoreListed(file: BackupFile) {
    if (busy) return
    const kindId = kindFromFileName(file.name)
    setBusy(kindId || 'file')
    setError('')
    setMessage('')
    try {
      const read = readBackupFile(file.name)
      if (!read?.ok) throw new Error(read?.error || '读取备份失败')
      await handleRestoreText(String(read.content || ''), '', file.name)
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败')
    } finally {
      setBusy('')
    }
  }

  async function removeListed(file: BackupFile) {
    if (!(await confirmDialog({ title: '删除备份', message: '删除「' + file.name + '」？', confirmLabel: '删除', danger: true }))) return
    const release = beginBackupOperation(localStorage)
    if (!release) { setError('另有备份或清理正在进行，请稍后重试'); return }
    try {
      if (!deleteBackupFile(file.name)) { setError('删除失败'); return }
      setFiles(old => old.filter(item => item.name !== file.name))
      const index = readBundleIndex(localStorage).filter((entry: any) => entry.name !== file.name)
      writeBundleIndex(localStorage, index)
      setBundleIndex(index)
      await refreshFiles()
    } finally { release() }
  }

  async function previewOperit(input: HTMLInputElement) {
    const file = input.files?.[0]
    input.value = ''
    if (!file || !isLocalMode() || busy || operitBusy.current) return
    operitBusy.current = true
    setBusy('operit')
    setOperit(null)
    setOperitAssistant('')
    setOperitPrivate(true)
    setError('')
    setMessage('')
    try {
      if (file.size > OPERIT_MAX_FILE_BYTES) throw new Error('文件超过 24 MB，请在 Operit 分批导出。')
      const raw = (await file.text()).replace(/^\uFEFF/,'')
      let envelope
      try { envelope = JSON.parse(raw) } catch { throw new Error('无法读取 JSON，请检查文件是否完整。') }
      if (envelope?.app === 'qijian') {
        const payload = parseBackup(raw)
        if (payload.kind !== 'memory') throw new Error('这是栖间备份，请从「'+(payload.kind==='full'?'整体数据':'分项备份')+'」恢复。')
        const lockedOwner=payload.assistant?.id
        if (lockedOwner && !assistants.some(item=>item.id===lockedOwner)) throw new Error('本机找不到这份记忆所属的助手，未恢复。')
        if (mounted.current) {setOperit({name:file.name,native:payload});setOperitAssistant(lockedOwner||'')}
      } else {
        const data = parseOperitExport(raw)
        if (mounted.current) setOperit({name:file.name, data})
      }
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : '读取 Operit 导出文件失败')
    } finally {
      operitBusy.current = false
      if (mounted.current) setBusy('')
    }
  }

  async function confirmOperit() {
    if (!operit || !isLocalMode() || busy || operitBusy.current) return
    const owner = assistants.find(assistant => assistant.id === operitAssistant)
    if (!owner) return
    if (operit.native) {
      operitBusy.current = true
      setBusy('operit')
      setError('')
      setMessage('')
      try { await applyRestore(operit.native,'memory',operit.name,owner) }
      catch(err) { if(mounted.current)setError(err instanceof Error ? err.message : '栖间记忆恢复失败') }
      finally { operitBusy.current=false;if(mounted.current)setBusy('') }
      return
    }
    const {data} = operit
    if(!data)return
    const kind = data.kind === 'chats' ? '会话' : '条记忆（直接生效）'
    const count = data.kind === 'chats' ? data.chats.length : data.memories.length
    if (!count) return
    operitBusy.current = true
    setBusy('operit')
    setError('')
    setMessage('')
    try {
      const ok = await confirmDialog({
        title:'导入 Operit',
        message:'将这份文件的 ' + count + ' ' + kind + '导入「' + owner.name + '」？请确认导出的内容属于这个助手。已有记录不会被覆盖。',
        confirmLabel:'导入',
      })
      if (!ok || !mounted.current || !isLocalMode()) return
      const result = data.kind === 'chats' ? await onImportChats(owner.id, protectOperitChats(data.chats, operitPrivate)) : await importOperitMemories(owner.id, data.memories)
      if (!mounted.current) return
      setOperit(null)
      setOperitAssistant('')
      setMessage('新增 ' + result.added + ' ' + kind
        + (result.activated ? '，另有 ' + result.activated + ' 条旧导入记忆已直接生效' : '')
        + '，跳过 ' + result.skipped + ' 项。'
        + (data.kind === 'memories' && (result.added || result.activated) ? '可在「设置 → 记忆」查看；原私密标记保留。' : ''))
    } catch (err) {
      if (mounted.current) setError(err instanceof Error ? err.message : 'Operit 导入失败')
    } finally {
      operitBusy.current = false
      if (mounted.current) setBusy('')
    }
  }

  async function abandonJournal() {
    if (busy || journal.active) return
    const ok = await confirmDialog({
      title: '确认放弃未完成的恢复？',
      message: '上次备份恢复在中途被结束，本机数据可能处于新旧混合状态，普通写入正被拒绝以免继续拼代。\n'
        + '· 推荐：重新完成一次段落齐全的完整恢复，成功后禁写自动解除。\n'
        + '· 确认放弃：清除禁写标记，接受当前可能混合的状态继续使用。之后再恢复仍可覆盖，但混合状态下新写的内容可能与恢复结果不一致。\n'
        + '放弃不会删除任何数据，只解除禁写。',
      confirmLabel: '确认放弃，解除禁写', danger: true,
    })
    if (!ok) return
    try {
      abandonRestoreJournal(localStorage, { acknowledged: true })
      setError('')
      setMessage('已确认放弃未完成的恢复，禁写解除，接受当前数据状态。建议尽快备份一份。')
    } catch (err) {
      setError(err instanceof Error ? err.message : '清除恢复标记失败')
    } finally {
      refreshJournal()
    }
  }

  async function runManualBundle() {
    if (busy) return
    setBusy('snapshot')
    setError('')
    setMessage('')
    try {
      const result = await runBackupPlan({
        people, storage: localStorage,
        available: backupFilesAvailable, list: listBackupFilesStrict,
        save: saveBackupFile, read: readBackupFile, remove: deleteBackupFile,
        build: buildBackupPayload, forceMode: 'manual', pool: nativePoolOps(),
      })
      if(!result.saved.length)throw new Error('没有生成已校验的备份：'+(result.skipped==='unavailable'?'本机备份服务不可用':result.skipped==='busy'?'已有备份正在运行，请稍后重试':'备份未完成'))
      setMessage((result.warning?recordFailure(result.warning,'备份'):null)||('手动备份已存（聊天文字+记忆，图片在图片池' + ((result as any).pool ? '，池里共 ' + (result as any).pool.totalFiles + ' 张' : '') + '）' + (result.pruned.length ? '，清理过期自动备份 ' + result.pruned.length + ' 份' : '')))
      await refreshFiles()
    } catch (err) {
      setError(err instanceof Error ? err.message : '备份失败')
    } finally {
      setBusy('')
    }
  }

  // 表格点格恢复该类；整行恢复束内全部分类——每日增量只有变化的分类，
  // 只能叫「恢复本次变化」，四类齐全（每周/手动）才叫「全部」完整恢复。
  // 都走 applyRestore，恢复前保险照常先存。
  async function restoreBundle(entry: any, categoryId: string) {
    if (busy) return
    setBusy('bundle')
    setError('')
    setMessage('')
    try {
      const read = readBackupFile(entry.name)
      if (!read?.ok) throw new Error(read?.error || '读取备份失败')
      const future = backupFutureVersion(String(read.content || ''))
      if (future) throw new Error('不支持此版本的备份文件：来自更新版本的栖间（备份版本 ' + future + '），请先升级栖间，未修改本机数据')
      const bundle = parseBundle(String(read.content || ''))
      if (!bundle) throw new Error('这不是新版分类备份文件')
      if (categoryId) {
        const payload = await decodeBundleCategory(bundle, categoryId)
        await applyBundleCategory(payload, categoryId, entry.name)
      } else {
        const merged = mergeCategoryPayloads(await decodeBundle(bundle))
        await attachBackupManifest(merged)
        const complete = bundleRestoreLabel(bundle.categories, bundle.slim === 1) === '全部'
        await applyRestore(merged, 'full', entry.name, undefined, { label: complete ? '全部（完整恢复）' : '恢复本次变化（仅本行有变化的分类，其他保持现状）', completeBundle: complete })
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '恢复失败')
    } finally {
      setBusy('')
    }
  }


  // 手动清理出口（补9/拍板F/H）：永不自动，确认后逐个删明示结果。
  async function cleanupInsurance() {
    if (busy) return
    const release = beginBackupOperation(localStorage)
    if (!release) { setError('另有备份或清理正在进行，请稍后重试'); return }
    setBusy('insurance-cleanup'); setError(''); setMessage('')
    try {
      const freshFiles = listBackupFilesStrict() as BackupFile[]
      if (insuranceFiles(freshFiles).length <= 3) { setMessage('保险不超过最近 3 份，无需清理。'); return }
      // Keep the newest verified insurance of each scope, and every unverifiable
      // file. A text-only slim point does not replace a legacy settings backup.
      const safePrune = await verifiedInsurancePrune(freshFiles, readBackupFile, nativePoolOps())
      if (!safePrune.length) { setMessage('没有确认可以安全删除的旧保险，全部保留。'); return }
      if (!(await confirmDialog({ title: '清理旧保险', message: '保留最近 3 份、各范围最后一份已验证保险及未能确认的文件，删除已被替代的 ' + safePrune.length + ' 份？', confirmLabel: '删除旧保险', danger: true }))) return
      const rechecked = await verifiedInsurancePrune(listBackupFilesStrict(), readBackupFile, nativePoolOps())
      const names = safePrune.filter((name: string) => rechecked.includes(name))
      let deleted = 0
      for (const name of names) if (deleteBackupFile(name)) deleted++
      setMessage('已删除旧保险 ' + deleted + '/' + safePrune.length + ' 份，其余保留。')
      await refreshFiles()
    } catch (err) { setError(err instanceof Error ? err.message : '清理保险失败') }
    finally { release(); setBusy('') }
  }
  async function cleanupPoolOrphans() {
    if (busy || !poolFilesAvailable()) return
    const release = beginBackupOperation(localStorage)
    if (!release) { setError('另有备份或清理正在进行，请稍后重试'); return }
    setBusy('pool-cleanup'); setError(''); setMessage('')
    try {
      const calculate = async () => {
        const referenced = await collectPoolReferencedHashes(listBackupFilesStrict(), {
          read: readBackupFile, parseBundle, decodeBundle, parseBackup, futureVersion: backupFutureVersion,
        })
        const known = readPoolKnownIndex(localStorage)
        for (const row of await listLocalAttachmentDescriptors()) {
          const entry = known[row.id]
          if (entry?.hash) referenced.add(entry.hash)
        }
        return poolOrphanPlan(listPoolFilesStrict(), referenced)
      }
      const plan = await calculate()
      if (!plan.count) { setMessage('图片池没有没人引用的图，无需清理。'); return }
      if (!(await confirmDialog({ title: '清理图片池', message: '有 ' + plan.count + ' 张图（' + formatBytes(plan.bytes) + '）没被本机附件和保留的备份引用，删除它们？还在引用的图不动。', confirmLabel: '删除', danger: true }))) return
      const current = new Set((await calculate()).orphans.map((row: any) => row.name))
      let deleted = 0
      for (const orphan of plan.orphans) if (current.has(orphan.name) && deletePoolFile(orphan.name)) deleted++
      setMessage('已删除仍无人引用的图片 ' + deleted + '/' + plan.count + ' 张。')
      await refreshFiles()
    } catch (err) { setError(err instanceof Error ? err.message : '清理图片池失败') }
    finally { release(); setBusy('') }
  }

  const occupancy = backupOccupancy(files, poolFiles)
  const modeLabel = (mode: string) => mode === 'weekly' ? '每周完整' : mode === 'manual' ? '手动' : '每日变化'
  const tableCategories = LEGACY_BACKUP_CATEGORIES.filter(c =>
    c.id === 'chat' || c.id === 'memory' || bundleIndex.some((entry: any) => entry.categories?.[c.id]))
  const verifiedAt = !listing && !directoryError && files.some(file => file.name === planState?.lastVerifiedName)
    ? Number(planState?.lastVerifiedAt) || 0 : 0
  const latestSlim = bundleIndex.find((entry: any) => entry.slim && !entry.categoriesUnknown)
  const nextWeeklyAt = planState?.lastWeeklyAt ? Number(planState.lastWeeklyAt) + 7 * 864e5 : 0
  const legacySecretNames = legacySecretBackupNames(files)
  const insuranceCount = insuranceFiles(files).length
  const latestAt = Math.max(0, ...files.map(file => Number(file.modifiedAt) || 0),
    ...bundleIndex.map((entry: any) => Date.parse(entry.createdAt || '') || 0))
  const latestLabel = (() => {
    if (!latestAt) return ''
    const date = new Date(latestAt), today = new Date()
    const day = (d: Date) => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate()
    const when = day(date) === day(today) ? '今天'
      : day(date) === day(new Date(today.getTime() - 86400000)) ? '昨天'
      : (date.getMonth() + 1) + '月' + date.getDate() + '日'
    return when + ' ' + date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  })()
  const renderKinds = (kinds: typeof BACKUP_KINDS) => <>{kinds.map(kind => {
    const locked = !!busy || listing || (isAssistantBackupKind(kind.id) && !backupAssistant)
    return <div className="backup-kind" key={kind.id}>
      <span className="backup-kind-text"><b>{kind.label}</b><small>{kind.desc}</small></span>
      <span className="backup-kind-actions">
        {!(kind as any).exportDisabled && <button type="button" className="backup-save" disabled={locked} onClick={() => void createBackup(kind.id)}>{busy === kind.id ? '备份中…' : '备份'}</button>}
        <label className={'backup-restore' + (locked ? ' disabled' : '')}>恢复
          <input type="file" accept="application/json,.json" aria-label={'从文件恢复' + kind.label} disabled={locked}
            onChange={event => void restoreFromFile(event.currentTarget, kind.id)}/>
        </label>
      </span>
    </div>})}</>
  const rowHead = (title: string, sub: string) => <summary className="backup-row-head">
    <span className="backup-kind-text"><b>{title}</b><small>{sub}</small></span>
    <QjChevron/></summary>
  return <section className="backup-center">
    {journal.leftover && <div className="backup-journal-alert" role="alert">
      <b>上次备份恢复未完成</b>
      <small>
        恢复在中途被结束，本机数据可能处于新旧混合状态；为防继续拼代，普通写入（聊天、记忆、设置、账本等）正被拒绝。
        {journal.entry?.at ? '未完成恢复开始于 ' + formatDate(journal.entry.at) + '。' : ''}
        重新完成一次段落齐全的完整恢复（下方「全部」/完整备份）成功后自动解除；分类恢复和每日增量「恢复本次变化」不会解除。
      </small>
      <button type="button" className="backup-journal-abandon" disabled={!!busy || journal.active}
        onClick={() => void abandonJournal()}>
        {journal.active ? '恢复进行中…' : '确认放弃恢复，解除禁写'}
      </button>
    </div>}
    {/* 预览图版式（顾惟 2026-12-16）：状态卡 → 大按钮 → 自动备份卡 →
        日期×分类表格 → 旧快照/分项/Operit/云同步收成行。文字说人话。 */}
    <div className={'backup-status' + (verifiedAt ? ' ok' : '')} role="status">
      <b>{listing ? '正在读取目录…' : directoryError ? '备份目录未确认' : verifiedAt ? '最近已验证完整' : latestAt ? '有备份文件，未确认能恢复' : '还没有备份'}</b>
      <small>{listing ? '只读取文件清单' : directoryError ? directoryError : verifiedAt
        ? formatDate(verifiedAt) + ' · ' + (poolCheck ? '图片校验 ' + (Number(poolCheck.wanted) - Number(poolCheck.missing || 0)) + '/' + poolCheck.wanted + ' 张通过' + (poolCheck.unbound ? '，有未绑定附件' : '') : '图片池本次未核验')
        : latestAt ? '最近文件：' + latestLabel : native ? BACKUP_DIR_LABEL : '浏览器下载'}</small>
      {directoryError && <button className="backup-restore" disabled={listing || !!busy} onClick={() => void refreshFiles()}>重读目录</button>}
    </div>
    <div className="backup-big-actions">
      <button type="button" className="backup-big backup-big-main" disabled={!!busy || listing}
        onClick={() => void (native ? runManualBundle() : createBackup('full'))}>
        <b>{busy === 'snapshot' || busy === 'full' ? '备份中…' : '备份一份'}</b>
        <small>聊天文字 + 记忆，图片进图片池</small>
      </button>
      <label className={'backup-big' + (busy ? ' disabled' : '')}>
        <b>恢复</b><small>从备份文件还原</small>
        <input type="file" accept="application/json,.json" aria-label="从备份文件恢复" disabled={!!busy}
          onChange={event => void restoreFromFile(event.currentTarget, '')}/>
      </label>
    </div>
    {legacySecretNames.length > 0 && <p className="backup-hint">旧备份可能含密钥，请勿外传。</p>}
    <div className="backup-auto-card">
      <div className="backup-auto-head"><b>自动备份</b>
        <span className={planEnabled && native ? 'backup-auto-on' : 'backup-auto-off'}>
          {!native ? '浏览器模式不可用' : planEnabled ? '已开启' : '已关闭'}</span></div>
      <label className="backup-auto-toggle"><input type="checkbox" checked={planEnabled} disabled={!native}
        onChange={event => { const next = event.currentTarget.checked; if (writeBackupPlanState(localStorage, { ...readBackupPlanState(localStorage), enabled: next })) setPlanEnabled(next); else setError('自动备份开关未能保存（恢复未完成期间暂停写入，或存储空间不足）。') }} />
        <span>每日变化 · 每周完整</span></label>
      {native && planEnabled && <small className="backup-auto-meta">下次：{nextWeeklyAt ? '每日首次前台空闲；每周约 ' + formatDate(nextWeeklyAt) : '首次前台空闲完整备份'}</small>}
      {native && !listing && !directoryError && <small className="backup-auto-meta">共 {files.length} 份 · {poolError ? '备份文件 ' + formatBytes(occupancy.totalBytes - occupancy.poolBytes) + '（图片池未确认）' : '占用 ' + formatBytes(occupancy.totalBytes)}<br/>自动 {formatBytes(occupancy.autoBytes)} · 图片池 {poolError ? '未确认' : occupancy.poolFiles + ' 张 ' + formatBytes(occupancy.poolBytes)}{occupancy.manualBytes ? ' · 手动 ' + formatBytes(occupancy.manualBytes) : ''}{occupancy.insuranceBytes ? ' · 保险 ' + formatBytes(occupancy.insuranceBytes) : ''}</small>}
      {planError && <p className="mcp-error" role="alert">最近一次自动备份失败{planError.at ? '（' + formatDate(planError.at) + '）' : ''}：{planError.message}。下次打开会重试，也可以点上面「备份一份」手动存。</p>}
    </div>
    {native && bundleIndex.length > 0 && <>
      <p className="backup-hint">点分类恢复单项；每日仅恢复本次变化，不是完整恢复。</p>
      <div className="backup-table-wrap"><table className="backup-table" aria-label="分类备份表">
        <thead><tr><th>日期</th>{tableCategories.map(c => <th key={c.id}>{c.label}</th>)}<th>图片池</th><th>恢复</th></tr></thead>
        <tbody>{(showAllBundles ? bundleIndex : bundleIndex.slice(0, 14)).map((entry: any) => <tr key={entry.name}>
          <td className="backup-table-date">{entry.date}<small>{modeLabel(entry.mode)}</small></td>
          {tableCategories.map(c => <td key={c.id}>{entry.categories?.[c.id]
            ? <button type="button" className="backup-table-cell" disabled={!!busy || listing || !!directoryError} aria-label={'恢复 ' + entry.date + ' 的' + c.label} onClick={() => void restoreBundle(entry, c.id)}>{formatBytes(entry.categories[c.id])}</button>
            : <span className="backup-table-empty">{entry.categoriesUnknown ? '?' : '—'}</span>}</td>)}
          <td>{entry.categoriesUnknown ? <span className="backup-table-empty">待查</span> : entry.slim ? <span className="backup-table-empty">{entry.mediaCount || 0} 张</span> : <span className="backup-table-empty">旧包内嵌</span>}</td>
          <td>{entry.categoriesUnknown ? <button type="button" className="backup-table-cell" disabled={!!busy || listing || !!directoryError} onClick={() => void inspectBundle(entry)}>读取分类</button> : null}<button type="button" className="backup-table-cell backup-table-all" disabled={!!busy || listing || !!directoryError} aria-label={'恢复 ' + entry.date + ' ' + (entry.categoriesUnknown ? '备份' : bundleRestoreLabel(entry.categories, entry.slim))} onClick={() => void restoreBundle(entry, '')}>{entry.categoriesUnknown ? '恢复' : bundleRestoreLabel(entry.categories, entry.slim)}</button></td>
        </tr>)}</tbody>
      </table></div>
      {bundleIndex.length > 14 && <button type="button" className="backup-table-more"
        onClick={() => setShowAllBundles(v => !v)}>{showAllBundles ? '收起' : '显示全部 ' + bundleIndex.length + ' 行'}<QjChevron open={showAllBundles}/></button>}
    </>}
    {native && !listing && !directoryError && bundleIndex.length === 0 && <p className="backup-hint">{planEnabled ? '还没有自动备份记录，开关已开启，到期会自动存；也可以先点「备份一份」。' : '还没有自动备份记录。打开上面的开关，或先点「备份一份」。'}</p>}
    {native && <details className="backup-row backup-files">
      {rowHead('旧快照与本机备份', listing ? '读取中' : directoryError ? '目录未确认' : '共 ' + files.length + ' 份')}
      {(showAllFiles ? files : files.slice(0, 12)).map(file => <div className="backup-file" key={file.name}>
        <span className="backup-file-text"><b>{file.name}</b><small>{formatDate(file.modifiedAt)} · {formatSize(file.size)} · 恢复时校验</small></span>
        <button type="button" className="backup-file-restore" disabled={!!busy || listing || !!directoryError} onClick={() => void restoreListed(file)}>恢复</button>
        <button disabled={!!busy || listing || !!directoryError} data-icon-action="" type="button" className="backup-file-delete" aria-label={'删除 ' + file.name} onClick={() => void removeListed(file)}><IconTrash size={14}/></button>
      </div>)}
      {files.length > 12 && <button type="button" className="backup-table-more"
        onClick={() => setShowAllFiles(v => !v)}>{showAllFiles ? '收起' : '显示全部 ' + files.length + ' 份'}<QjChevron open={showAllFiles}/></button>}
    </details>}
    <details className="backup-row">
      {rowHead('分项备份与恢复', '聊天、记忆与旧配置')}
      <div className="backup-operit-target"><span>聊天与记忆助手</span>
        <SoftSelect ariaLabel="聊天与记忆助手" placeholder="请选择助手" value={backupAssistantId} disabled={!!busy}
          onChange={setBackupAssistantId} options={[{value:'',label:'请选择助手'},...assistants.map(assistant=>({value:assistant.id,label:assistant.name}))]}/>
      </div>
      {renderKinds(BACKUP_KINDS.filter(kind => kind.id !== 'full'))}
    </details>
    <details className="backup-row" open={!!operit || undefined}>
      {rowHead('从 Operit 导入', '导入聊天和记忆文件')}
      <div className="backup-kind">
        <span className="backup-kind-text"><small>{isLocalMode() ? '选 Operit 导出的聊天或记忆文件，导入前会先让你确认归到哪位助手。' : 'Operit 导入仅在本机模式可用。'}</small></span>
        <span className="backup-kind-actions">
          <button type="button" className="backup-restore" disabled={!!busy || !isLocalMode()} onClick={() => operitFile.current?.click()}>选择文件</button>
          <input ref={operitFile} hidden type="file" accept=".json,application/json" aria-label="选择 Operit 导出文件"
            disabled={!!busy || !isLocalMode()} onChange={event => void previewOperit(event.currentTarget)} />
        </span>
      </div>
      {operit && isLocalMode() && <div className="backup-operit-preview">
        <b>{operit.name}</b>
        {operit.native && <p className="backup-hint">识别为栖间记忆备份。{operit.native.assistant?.id ? '已选中原助手。' : '先选要恢复的助手。'} 确认后仅恢复这一位，不覆盖聊天。</p>}
        {operit.data && <p className="backup-hint">{operit.data.kind === 'chats'
          ? '识别到 ' + operit.data.chats.length + ' 个会话、' + operit.data.messages + ' 条消息。仅导入当前选中的回复版本。'
            + (operit.data.omitted ? ' 跳过 ' + operit.data.omitted + ' 条非聊天或空消息。' : '')
          : '识别到 ' + operit.data.memories.length + ' 条记忆，导入后归到所选助手并直接生效，原私密标记保留。'
            + (operit.data.links ? ' 不导入 Operit 的记忆连线。' : '')}
          {operit.data.skip ? ' 另有 ' + operit.data.skip + ' 项重复或格式不支持。' : ''}
          {operit.data.redactions ? ' 已隐藏 ' + operit.data.redactions + ' 处疑似密钥或口令。' : ''}
        </p>}
        {operit.data?.kind === 'chats' && operit.data.chats.length > 0 &&
          <p className="backup-hint">会话：{operit.data.chats.slice(0, 4).map(chat => chat.title).join('、')}{operit.data.chats.length > 4 ? ' 等' : ''}</p>}
        <div className="backup-operit-target"><span>目标助手</span>
          <SoftSelect ariaLabel="目标助手" placeholder="请选择助手" value={operitAssistant} disabled={!!busy || !!operit.native?.assistant?.id}
            onChange={setOperitAssistant} options={[{value:'',label:'请选择助手'},...assistants.map(assistant=>({value:assistant.id,label:assistant.name}))]}/>
        </div>
        {operit.data?.kind === 'chats' && <div className="backup-operit-preview-privacy">
          <label><input type="checkbox" checked={operitPrivate} disabled={!!busy} onChange={event => setOperitPrivate(event.currentTarget.checked)} /> 将导入聊天按私密保护</label>
          <small>{operitPrivate ? '受保护的原话只留在原窗口，不参与跨窗检索。' : '普通对话可在同一助手的其他私聊中按需检索，原文件标记为私密的内容仍受保护。'}</small>
        </div>}
        <span className="backup-kind-actions">
          <button type="button" className="backup-restore" disabled={!!busy} onClick={() => { setOperit(null); setOperitAssistant('') }}>取消</button>
          <button type="button" className="backup-save" disabled={!!busy || !operitAssistant ||
            (!operit.native && !(operit.data?.kind === 'chats' ? operit.data.chats.length : operit.data?.memories.length))}
            onClick={() => void confirmOperit()}>{operit.native ? '恢复记忆' : '导入'}</button>
        </span>
      </div>}
    </details>
    {error && <p className="mcp-error" role="alert">{error}</p>}
    {message && <p className="mcp-notice" role="status">{message}</p>}
    {native && <details className="backup-row">
      {rowHead('备份检查与清理', '按需校验图片、清理旧份')}
      <p className="backup-hint">检查会读取备份和图片，可能耗时。未确认的恢复点不能当作已验证。</p>
      <div className="backup-kind-actions">
        {latestSlim && <button type="button" className="backup-restore" disabled={!!busy || listing || !!directoryError || !poolFilesAvailable()} onClick={() => void inspectBundle(latestSlim, true)}>{busy === 'bundle-inspect' ? '检查中…' : '核验最近图片池'}</button>}
        <button type="button" className="backup-restore" disabled={!!busy || listing || !!directoryError} onClick={() => void cleanupInsurance()}>清理旧保险（{insuranceCount}份）</button>
        <button type="button" className="backup-restore" disabled={!!busy || listing || !!directoryError || !!poolError || !poolFilesAvailable()} onClick={() => void cleanupPoolOrphans()}>清理未引用图片</button>
      </div>
      {poolError && <p className="mcp-error" role="alert">{poolError}</p>}
    </details>}
    <details className="backup-row">
      {rowHead('备份范围与保密', legacySecretNames.length ? legacySecretNames.length + ' 份旧备份可能含密钥' : '新备份不含密钥')}
      <p className="backup-hint">新备份含聊天、记忆、图片及语音；不含模型、世界书、MCP、主题、设置。旧整体/模型/保险备份可能含 Key，请勿外传。恢复前先存保险；手动备份、保险、图片池不会自动删除。</p>
    </details>
  </section>
}
