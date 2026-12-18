import { IconArrowDown, IconArrowUp, IconClock, IconDatabase, QjChevron } from './icons'
import { summarizeTokenUsage } from './messagePresentation.mjs'
import './TokenUsageDetails.css'

const icons = { 输入: IconArrowUp, 输出: IconArrowDown, 缓存: IconDatabase, 耗时: IconClock }

export function TokenUsageDetails({usage}: {usage:unknown}) {
  const summary = summarizeTokenUsage(usage)
  return <details className="qj-token">
    <summary><span className="qj-disclosure-label">{summary.label}</span><QjChevron/></summary>
    <div className="qj-token-body">
      {summary.rows.map(row => {
        const Icon=icons[row.label]
        return <div className="qj-token-stat" key={row.label} title={
          row.label==='缓存'?'缓存命中，已包含在输入内':row.label
        }>
          <Icon size={12}/>
          {row.label==='耗时'?<span>耗时</span>:<span className="qj-token-stat-label">{row.label} </span>}
          <span>{row.value}</span>
        </div>
      })}
    </div>
  </details>
}
