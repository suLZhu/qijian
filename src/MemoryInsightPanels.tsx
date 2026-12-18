// 221 G3：记忆维护里的「事件进展」与「记忆调试」两块（消费侧 UI）。
// 事件线程由记忆记录派生（memoryEvents）；调试记录由 G2 写入 localStorage，
// 这里只读展示，无记录时诚实空态。图标走 QjChevron（IconImage），无内联 svg。
import { useState } from 'react'
import { QjChevron } from './icons'
import { useMemoryRecords } from './memoryGovernance'
import { deriveEventThreads, mergeMidTermEvents } from './memoryEvents.mjs'
import { listMidTermDays } from './midTermMemory.mjs'
import { readMemoryDebugRecords } from './memoryDebug.mjs'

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
    </div>
    {!records.length && <p className="tool-dash-note">暂无逐轮调试记录。记录接入后，这里逐轮展开发送原文层级、检索词、命中与选中、过滤原因、各层 token 和耗时。</p>}
    {records.map((record, index) => <details key={record.at + '-' + index} className="memory-debug-round">
      <summary>
        <span className="qj-disclosure-label">{formatAt(record.at)}{record.query ? ' · ' + record.query.slice(0, 40) : ''}</span>
        <small>{record.selected.length} 选中 · {record.layerTokens} token{record.durationMs != null ? ' · ' + Math.round(record.durationMs) + 'ms' : ''}</small>
        <QjChevron />
      </summary>
      <div className="memory-debug-body">
        <p>检索词：{record.terms.length ? record.terms.join('、') : '（无）'}</p>
        <p>耗时：{record.durationMs != null ? Math.round(record.durationMs) + 'ms' : '未记录'}</p>
        {record.vector && <p>向量：{record.vector.enabled ? '已开启' + (record.vector.model ? '（' + record.vector.model + '）' : '') + (record.vector.rerankUsed ? ' · 已重排' : '') : '未开启'}{record.vector.degraded ? ' · ' + record.vector.degraded : ''}</p>}
        <h4>发送原文层级</h4>
        {record.layers.length ? record.layers.map((layer, layerIndex) => <details key={layerIndex} className="memory-debug-layer">
          <summary><span className="qj-disclosure-label">{layer.name}</span>
            <small>{layer.tokens != null ? layer.tokens + ' token' : 'token 未记录'}</small><QjChevron /></summary>
          <pre>{layer.text || '（原文未记录）'}</pre>
        </details>) : <p className="tool-dash-note">本轮未记录发送层级。</p>}
        <h4>命中（{record.hits.length}）</h4>
        {record.hits.length ? <ul>{record.hits.map((hit, hitIndex) => <li key={hitIndex}>
          {hit.title || hit.id}{hit.channel ? ' · ' + channelLabel(hit.channel) : ''}{hit.score != null ? ' · 分数 ' + hit.score : ''}
        </li>)}</ul> : <p className="tool-dash-note">无命中记录。</p>}
        <h4>选中（{record.selected.length}）</h4>
        {record.selected.length ? <ul>{record.selected.map((hit, hitIndex) => <li key={hitIndex}>
          {hit.title || hit.id}{hit.channel ? ' · ' + channelLabel(hit.channel) : ''}
        </li>)}</ul> : <p className="tool-dash-note">本轮没有选中记忆。</p>}
        <h4>被过滤（{record.filtered.length}）</h4>
        {record.filtered.length ? <ul>{record.filtered.map((item, itemIndex) => <li key={itemIndex}>
          {item.title || item.id}：{item.reason}
        </li>)}</ul> : <p className="tool-dash-note">无过滤记录。</p>}
      </div>
    </details>)}
  </div>
}
