import { usageRows, groupUsageRows, readMediaUsage, MEDIA_USAGE_CHANGED } from './usageLedger.mjs'
import { useEffect, useMemo, useState } from 'react'
import { localAgentUsageMessages, subscribeLocalAgentEvents } from './localAgentRuns.mjs'
import { SoftSelect } from './SoftSelect'
import { QjChevron } from './icons'
import './UsageStats.css'

// AI 用量统计：按助手切换；同一助手用过多个模型时，每个模型可单独设置
// 「按量（元/千 Token）」或「按次（元/次）」价格。价格只存本机。
const PRICING_KEY = 'ai-home.usagePricing'

type Mode = 'perToken' | 'perCall'
type Price = { mode: Mode; price: string; inputPrice?: string; outputPrice?: string; cachePrice?: string; amount?: string }
type Usage = { at?: string; model?: string; promptTokens?: number; completionTokens?: number }
type Msg = { role?: string; usage?: Usage }
type Conv = { messages?: Msg[] }

function loadPricing(): Record<string, Record<string, Price>> {
  try {
    const raw = localStorage.getItem(PRICING_KEY)
    const v = raw ? JSON.parse(raw) : {}
    if (!v || typeof v !== 'object') return {}
    // 兼容旧结构：{ assistant: { mode, price } } → { assistant: { '*': { mode, price } } }
    const out: Record<string, Record<string, Price>> = {}
    for (const [person, value] of Object.entries<any>(v)) {
      if (value && typeof value === 'object' && typeof value.price === 'string' && typeof value.mode === 'string') {
        out[person] = { '*': { mode: value.mode, price: value.price } }
      } else if (value && typeof value === 'object') {
        out[person] = value
      }
    }
    return out
  } catch { return {} }
}

function savePricing(all: Record<string, Record<string, Price>>) {
  try { localStorage.setItem(PRICING_KEY, JSON.stringify(all)) } catch { /* 隐私模式 */ }
}

function costOf(row: {calls:number;tokens:number;promptTokens:number;completionTokens:number;cachedTokens:number}, p: Price | undefined) {
  const amount = p?.amount?.trim()
  if (amount && Number.isFinite(Number(amount)) && Number(amount) >= 0) return Number(amount)
  if (!p) return 0
  const value=(raw:string|undefined)=>Math.max(0,Number(raw)||0)
  if(p.mode==='perCall')return row.calls*value(p.price)
  if(p.inputPrice===undefined&&p.outputPrice===undefined&&p.cachePrice===undefined)return row.tokens*value(p.price)/1000
  const cached=Math.min(row.promptTokens,row.cachedTokens)
  return ((row.promptTokens-cached)*value(p.inputPrice)+row.completionTokens*value(p.outputPrice)+cached*value(p.cachePrice))/1000
}


export function UsageStats({ person, conversations, models, vendors }: {
  person: string
  conversations: Record<string, Conv[]>
  models: Record<string, string>
  vendors?: {id:string;name:string}[]
}) {
  const [pricing, setPricing] = useState<Record<string, Record<string, Price>>>(() => loadPricing())
  const [runRevision, setRunRevision] = useState(0)
  useEffect(() => subscribeLocalAgentEvents(event => { if (event.type === 'run_finished' || event.type === 'run_usage') setRunRevision(value => value + 1) }), [])

  useEffect(() => {
    const onMedia = (event: Event) => {
      if ((event as CustomEvent).detail === person) setRunRevision(value => value + 1)
    }
    window.addEventListener(MEDIA_USAGE_CHANGED, onMedia)
    return () => window.removeEventListener(MEDIA_USAGE_CHANGED, onMedia)
  }, [person])

  const rows = useMemo(() => {
    let agentMessages: Msg[] = [], mediaMessages: unknown[] = []
    try { agentMessages = localAgentUsageMessages(person) } catch { /* storage unavailable */ }
    try { mediaMessages = readMediaUsage(localStorage,person) } catch { /* storage unavailable */ }
    return usageRows([...(conversations[person] || []),{messages:[...mediaMessages, ...agentMessages]}],vendors)
  }, [person, conversations, runRevision, vendors])

  const priceFor = (person: string, model: string): Price => {
    const map = pricing[person] || {}
    return map[model] || map['*'] || { mode: 'perToken', price: '' }
  }
  const patchPrice = (person: string, model: string, next: Partial<Price>) => {
    const map = { ...(pricing[person] || {}) }
    map[model] = { ...priceFor(person, model), ...next }
    const all = { ...pricing, [person]: map }
    setPricing(all)
    savePricing(all)
  }

  const totals = rows.reduce((acc, row) => {
    acc.calls += row.calls
    acc.tokens += row.tokens
    if (row.identified && !row.subscription) acc.cost += costOf(row, priceFor(person, row.key))
    return acc
  }, { calls: 0, tokens: 0, cost: 0 })
  const groups = groupUsageRows(rows)
  const hasPricedSource = rows.some(row => row.identified && !row.subscription)
  const latest = rows[0] ? rows[0].vendor + ' · ' + rows[0].model : (models[person] || '')

  return <div className="qj-usage-ledger" aria-label="当前助手用量">
    <div className="qj-usage-metrics">
      <div><small>API 花费（估算）</small><b>{hasPricedSource?'≈ ¥'+totals.cost.toFixed(2):'—'}</b></div>
      <div><small>调用次数</small><b>{totals.calls}</b></div>
      <div><small>Token 总量</small><b>{totals.tokens.toLocaleString()}</b></div>
    </div>

    <div className="qj-usage-recent"><small>{rows.length?'最近使用':'当前配置模型'}</small><b title={latest}>{latest || '（未设置）'}</b></div>

    <div className="qj-usage-models" key={person}>
      {rows.length === 0 && <p className="qj-usage-note">这个助手还没有带用量记录的消息。</p>}
      {groups.map(group => <section className="qj-usage-source" key={group.key}>
        <h3>{group.vendor}{group.subscription?' · 订阅':''}</h3>
        {group.rows.map(row => {
          const billable = row.identified && !row.subscription
          const p = priceFor(person, row.key)
          return <details className="qj-usage-model" key={row.key}>
            <summary className="qj-usage-model-head">
              <b title={row.vendor+' · '+row.model}>{row.model}</b>
              <small>{!row.subscription&&row.calls+' 次 · '}{row.tokens.toLocaleString()} Token</small>
              <span className="qj-usage-model-cost">{billable?'≈ ¥'+costOf(row,p).toFixed(2):null}</span><QjChevron/>
            </summary>
            <div className="qj-usage-details">
              {row.sites.length>0&&<small>请求站点：{row.sites.join('、')}</small>}
              <small>输入 {row.promptTokens.toLocaleString()} · 输出 {row.completionTokens.toLocaleString()} · 缓存 {row.cachedTokens.toLocaleString()} Token</small>
            </div>
            {billable && <div className="qj-usage-edit"><label className="qj-usage-field">计费方式
              <SoftSelect ariaLabel={'计费方式 ' + row.model} value={p.mode} onChange={(value) => patchPrice(person, row.key, { mode: value as Mode })} options={[{ value: 'perToken', label: '按量（元 / 千 Token）' }, { value: 'perCall', label: '按次（元 / 次）' }]}/>
            </label>
            {p.mode==='perCall'?<label className="qj-usage-field">单价（元 / 次）<input aria-label={'单价 '+row.model} type="number" min="0" step="0.0001" value={p.price} onChange={e=>patchPrice(person,row.key,{price:e.target.value})}/></label>:<div className="qj-usage-prices">{([['inputPrice','输入'],['outputPrice','输出'],['cachePrice','缓存']] as const).map(([key,label])=><label className="qj-usage-field" key={key}>{label}（元 / 千 Token）<input aria-label={label+'单价 '+row.model} type="number" min="0" step="0.0001" value={p[key]??p.price} onChange={e=>patchPrice(person,row.key,{inputPrice:p.inputPrice??p.price,outputPrice:p.outputPrice??p.price,cachePrice:p.cachePrice??p.price,[key]:e.target.value})}/></label>)}</div>}
            <label className="qj-usage-field">实付总额（元）
              <input type="number" min="0" step="0.01" value={p.amount || ''} placeholder="留空按单价估算" onChange={e => patchPrice(person, row.key, { amount: e.target.value })}/>
            </label></div>}
          </details>
        })}
      </section>)}
    </div>
    <p className="qj-usage-note">订阅只统计 Token。没有记录来源的旧账保留用量，不计入 API 金额。API 价格只存本机。</p>
  </div>
}
