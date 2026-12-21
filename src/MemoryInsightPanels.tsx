// 221 G3：记忆维护里的「事件进展」与「记忆调试」两块（消费侧 UI）。
// 事件线程由记忆记录派生（memoryEvents）；调试记录由 G2 写入 localStorage，
// 这里只读展示，无记录时诚实空态。图标走 QjChevron（IconImage），无内联 svg。
import { useState } from 'react'
import { QjChevron } from './icons'
import { useMemoryRecords } from './memoryGovernance'
import { deriveEventThreads, mergeMidTermEvents } from './memoryEvents.mjs'
import { listMidTermDays } from './midTermMemory.mjs'
import { readMemoryDebugRecords } from './memoryDebug.mjs'
import { clearRecallDebug } from './vectorRecall.mjs'
import { confirmDialog } from './uiDialog'

const CHANNEL_LABEL: Record<string, string> = {
  recent: '近期相关', facts: '语义历史', stable: '稳定事实', unfinished: '未完成约定',
  pinned: '置顶', emotion: '情绪', relationship: '相处规则', keyword: '关键词', semantic: '语义',
}
const channelLabel = (channel: string) => channel.split('+').map(part => CHANNEL_LABEL[part] || part).join('+')
function formatAt(iso: string): string {
  const date = new Date(iso)
  if (!iso || Number.isNaN(date.getTime())) return iso || '时间未知'
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })
}

export function MemoryEventsPanel({ person }: { person: string }) {
  const { records, error, loading } = useMemoryRecords(person)
  // 中期摘要事件只读合并（不写库、与已有节点去重）。
  const threads = mergeMidTermEvents(deriveEventThreads(records, { person }), listMidTermDays(person))
  if (loading && !records.length) return <p className="tool-dash-note">正在读取事件…</p>
  if (error && !records.length) return <p className="tool-dash-error" role="alert">{error}</p>
  if (!threads.length) return <p className="tool-dash-note">还没有事件记录。整理轮沉淀带事件的记忆、中期摘要产出事件后，这里按事件列出进展和时间线。</p>
  return <div className="memory-events">
    {threads.map(thread => <details key={thread.id} className="memory-event">
      <summary>
        <span className="qj-disclosure-label">{thread.title}</span>
        <small>{thread.status === 'done' ? '已完成' : '进行中'} · 最新 {formatAt(thread.latest.at)}</small>
        <QjChevron />
      </summary>
      <p className="memory-event-latest">最新进展：{thread.latest.text}</p>
      <ol className="memory-event-timeline">
        {thread.nodes.map((node, index) => <li key={node.recordId + '-' + index}>
          <time>{formatAt(node.at)}</time><span>{node.text}{node.source === 'midterm' ? '（中期摘要）' : ''}</span>
        </li>)}
      </ol>
    </details>)}
  </div>
}

export function MemoryDebugPanel({ person }: { person: string }) {
  const [, setTick] = useState(0)
  const records = readMemoryDebugRecords(globalThis.localStorage, person)
  return <div className="memory-debug">
    <div className="memory-auto-actions">
      <button type="button" onClick={() => setTick(tick => tick + 1)}>刷新记录</button>
      {!!records.length && <button type="button" onClick={async () => {
        if (await confirmDialog({ title: '清除调试记录', message: '清除本机保存的逐轮检索记录（含查询与召回片段）？', danger: true, confirmLabel: '清除' })) {
          clearRecallDebug(globalThis.localStorage, person); setTick(tick => tick + 1)
        }
      }}>清除调试记录</button>}
    </div>
    <p className="tool-dash-note">私密轮不写调试记录；token 为估算（字节/4），不是接口实报。命中=候选池，选中=真注入。</p>
    {!records.length && <p className="tool-dash-note">暂无逐轮调试记录。聊一轮后，这里逐轮展开发送原文层级（含中期/画像/梦痕/钩子）、检索词、命中与选中、过滤原因、各层 token 估算和耗时。</p>}
    {records.map((record, index) => <details key={record.at + '-' + index} className="memory-debug-round">
      <summary>
        <span className="qj-disclosure-label">{formatAt(record.at)}{record.query ? ' · ' + record.query.slice(0, 40) : ''}</span>
        <small>{record.hits.length} 命中 · {record.selected.length} 选中 · 约 {record.layerTokens} token（估算）{record.durationMs != null ? ' · ' + Math.round(record.durationMs) + 'ms' : ''}</small>
        <QjChevron />
      </summary>
      <div className="memory-debug-body">
        <p>检索词：{record.terms.length ? record.terms.join('、') : '（无）'}</p>
        <p>耗时：{record.durationMs != null ? Math.round(record.durationMs) + 'ms' : '未记录'}</p>
        {record.vector && <p>向量：{record.vector.enabled ? '已开启' + (record.vector.model ? '（' + record.vector.model + '）' : '') + (record.vector.rerankUsed ? ' · 已重排' : '') : '未开启'}{record.vector.degraded ? ' · ' + record.vector.degraded : ''}</p>}
        <h4>发送原文层级</h4>
        {record.layers.length ? record.layers.map((layer, layerIndex) => <details key={layerIndex} className="memory-debug-layer">
          <summary><span className="qj-disclosure-label">{layer.name}</span>
            <small>{layer.tokens != null ? '约 ' + layer.tokens + ' token（估算）' : 'token 未记录'}{layer.truncated ? ' · 已截断显示（原文 ' + layer.originalChars + ' 字）' : ''}</small><QjChevron /></summary>
          <pre>{layer.text || '（本层本轮为空）'}{layer.truncated ? '\n…（调试记录截断，原文共 ' + layer.originalChars + ' 字）' : ''}</pre>
        </details>) : <p className="tool-dash-note">本轮未记录发送层级。</p>}
        <h4>候选命中（{record.hits.length}，含没选上的）</h4>
        {record.hits.length ? <ul>{record.hits.map((hit, hitIndex) => <li key={hitIndex}>
          {hit.title || hit.id}{hit.channel ? ' · ' + channelLabel(hit.channel) : ''}{hit.score != null ? ' · 分数 ' + hit.score : ''}
        </li>)}</ul> : <p className="tool-dash-note">无命中记录。</p>}
        <h4>真注入选中（{record.selected.length}）</h4>
        {record.selected.length ? <ul>{record.selected.map((hit, hitIndex) => <li key={hitIndex}>
          {hit.title || hit.id}{hit.channel ? ' · ' + channelLabel(hit.channel) : ''}
        </li>)}</ul> : <p className="tool-dash-note">本轮没有选中记忆。</p>}
        <h4>被过滤（{record.filtered.length}）</h4>
        {record.filtered.length ? <ul>{record.filtered.map((item, itemIndex) => <li key={itemIndex}>
          {item.title || item.id}{item.channel ? ' · ' + channelLabel(item.channel) : ''}{item.score != null && item.score > 0 ? ' · 分数 ' + item.score : ''}：{item.reason}
        </li>)}</ul> : <p className="tool-dash-note">无过滤记录。</p>}
      </div>
    </details>)}
  </div>
}
