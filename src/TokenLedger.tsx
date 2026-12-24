import { readMediaUsage, readMediaUsageState, MEDIA_USAGE_CHANGED } from './usageLedger.mjs'
import { parseStoredJson, preserveCorruptRaw } from './corruptBackup.mjs'
import { ordinaryRestoreWriteError } from './restoreWriteGate.mjs'
import { recordUserNotice } from './safeMode.mjs'
import {
  foldTokenLedgerStockAsync, loadTokenLedger, tokenLedgerRows,
  TOKEN_LEDGER_CHANGED, type TokenLedgerRow,
} from './tokenLedger.mjs'
import { useEffect, useMemo, useState } from 'react'
import { localAgentUsageMessages } from './localAgentRuns.mjs'
import { SoftSelect } from './SoftSelect'
import { QjChevron } from './icons'
import './TokenLedger.css'

// Token 累计账（226）：按助手（顶部切换）+ 渠道 + 模型只增累计，
// 无本日/本周/本月周期。页面只读累计表；价格是配置，仍在行内展开维护，
// 存本机 ai-home.usagePricing（与旧账本同键同格式，旧价格直接沿用）。
const PRICING_KEY = 'ai-home.usagePricing'

type Mode = 'perToken' | 'perCall'
type Price = { mode: Mode; price: string; inputPrice?: string; outputPrice?: string; cachePrice?: string; amount?: string }
type Conv = { id?: string; messages?: unknown[] }

// 价格损坏不当空覆盖：保留原文备份键，页面明示且禁止改价写回。
let pricingCorrupt = false
function loadPricing(): Record<string, Record<string, Price>> {
  try {
    const raw = localStorage.getItem(PRICING_KEY)
    const parsed = parseStoredJson(raw, v => !!v && typeof v === 'object' && !Array.isArray(v))
    if (parsed.status === 'corrupt') {
      pricingCorrupt = true
      preserveCorruptRaw(localStorage, PRICING_KEY, raw)
      return {}
    }
    pricingCorrupt = false
    const v = parsed.status === 'ok' ? parsed.value : {}
    const out: Record<string, Record<string, Price>> = {}
    for (const [person, value] of Object.entries<any>(v as Record<string, unknown>)) {
      if (value && typeof value === 'object' && typeof value.price === 'string' && typeof value.mode === 'string') {
        out[person] = { '*': { mode: value.mode, price: value.price } }
      } else if (value && typeof value === 'object') {
        out[person] = value
      }
    }
    return out
  } catch { return {} }
}

// 聊天 Token 面板按模型名存的价格（元/百万）作种子：账本没设价时带入，
// 免得同一模型两处价格对不上。账本里改价后以账本为准。
function seedFromModelPricing(model: string): Price | undefined {
  try {
    const rawSeed = localStorage.getItem('ai-home.modelPricing')
    const parsedSeed = parseStoredJson(rawSeed, v => !!v && typeof v === 'object' && !Array.isArray(v))
    if (parsedSeed.status === 'corrupt') {
      preserveCorruptRaw(localStorage, 'ai-home.modelPricing', rawSeed)
      return undefined
    }
    const all = (parsedSeed.status === 'ok' ? parsedSeed.value : {}) as Record<string, any>
    const value = all?.[model]
    if (!value) return undefined
    const perThousand = (raw: unknown) => {
      const n = Number(raw)
      return Number.isFinite(n) && n > 0 ? String(n / 1000) : ''
    }
    if (value.mode === 'perCall') return { mode: 'perCall', price: String(value.perCall ?? '') }
    const input = perThousand(value.input), output = perThousand(value.output), cache = perThousand(value.cache)
    if (!input && !output && !cache) return undefined
    return { mode: 'perToken', price: '', inputPrice: input, outputPrice: output, cachePrice: cache }
  } catch { return undefined }
}

const priceKeyOf = (row: TokenLedgerRow) => JSON.stringify([row.channelKey, row.model, row.subscription])

function costOf(row: TokenLedgerRow, p: Price | undefined) {
  const amount = p?.amount?.trim()
  if (amount && Number.isFinite(Number(amount)) && Number(amount) >= 0) return Number(amount)
  if (!p) return 0
  const value = (raw: string | undefined) => Math.max(0, Number(raw) || 0)
  if (p.mode === 'perCall') return row.calls * value(p.price)
  if (p.inputPrice === undefined && p.outputPrice === undefined && p.cachePrice === undefined) {
    return row.totalTokens * value(p.price) / 1000
  }
  const cached = Math.min(row.promptTokens, row.cachedTokens)
  return ((row.promptTokens - cached) * value(p.inputPrice)
    + row.completionTokens * value(p.outputPrice)
    + cached * value(p.cachePrice)) / 1000
}

const fmt = (n: number) => n.toLocaleString('zh-CN')
let lastStockFoldAt = 0

export function TokenLedgerPage({ person, conversations, models, vendors }: {
  person: string
  conversations: Record<string, Conv[]>
  models: Record<string, string>
  vendors?: { id: string; name: string }[]
}) {
  const [pricing, setPricing] = useState<Record<string, Record<string, Price>>>(() => loadPricing())
  // 31：页面先读缓存账本立即渲染；存量折算分片在后台跑，不再同步
  // 扫全库冻结数百毫秒。折算每会话至多一次（5 分钟内重开不重扫），
  // 新用量走入账事件实时刷新。
  const [ledger, setLedger] = useState(() => {
    try { return loadTokenLedger(localStorage) } catch { return { version: 1 as const, migratedAt: '', rows: {}, seen: [] } }
  })
  useEffect(() => {
    // 227：账本缓存是同一对象引用且折算原地 mutate，setLedger 必须换引用，否则 React 跳过渲染、页面恒零。
    let alive = true
    const bump = () => { try { const next = loadTokenLedger(localStorage); setLedger({ ...next, rows: { ...next.rows } }) } catch { /* ignore */ } }
    window.addEventListener(TOKEN_LEDGER_CHANGED, bump)
    window.addEventListener(MEDIA_USAGE_CHANGED, bump)
    const now = Date.now()
    if (now - lastStockFoldAt > 5 * 60 * 1000) {
      const assistants = new Set([...Object.keys(conversations), person])
      const mediaByAssistant: Record<string, unknown[]> = {}
      const agentMessagesByAssistant: Record<string, { usage?: unknown; runId?: string }[]> = {}
      for (const id of assistants) {
        try { mediaByAssistant[id] = readMediaUsage(localStorage, id) } catch { /* storage unavailable */ }
        try { agentMessagesByAssistant[id] = localAgentUsageMessages(id) } catch { /* storage unavailable */ }
      }
      void foldTokenLedgerStockAsync(localStorage, {
        conversationsByAssistant: conversations as Record<string, unknown[]>,
        mediaByAssistant, agentMessagesByAssistant, vendors, notify: false,
      }).then(result => {
        // 折算成功后才盖时间：失败/损坏不盖，下次打开还会重试。
        if (!result.corrupt) lastStockFoldAt = Date.now()
        if (alive) setLedger({ ...result.ledger, rows: { ...result.ledger.rows } })
      }).catch(() => { /* 折算失败账面照常显示，下次打开重试 */ })
    }
    return () => {
      alive = false
      window.removeEventListener(TOKEN_LEDGER_CHANGED, bump)
      window.removeEventListener(MEDIA_USAGE_CHANGED, bump)
    }
    // 只在挂载时折算一次；conversations/person 变化不重扫。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rows = useMemo(() => tokenLedgerRows(ledger, person), [ledger, person])

  const priceFor = (row: TokenLedgerRow): Price => {
    const map = pricing[person] || {}
    return map[priceKeyOf(row)] || map['*'] || seedFromModelPricing(row.model) || { mode: 'perToken', price: '' }
  }
  const patchPrice = (row: TokenLedgerRow, next: Partial<Price>) => {
    if (pricingCorrupt) return // 价格原文损坏保留中，禁止用空表覆盖
    const key = priceKeyOf(row)
    const map = { ...(pricing[person] || {}) }
    map[key] = { ...priceFor(row), ...next }
    const all = { ...pricing, [person]: map }
    setPricing(all)
    // journal 禁写（rescan 82c0 P1-2）：定价只在会话内生效，
    // 不落盘拼代，诊断明示未保存。
    if (ordinaryRestoreWriteError(localStorage)) { recordUserNotice('备份恢复未结束，Token 定价未保存（仅本次会话生效），请先完成恢复', '存储落盘'); return }
    try { localStorage.setItem(PRICING_KEY, JSON.stringify(all)) } catch { /* 隐私模式 */ }
  }

  const totals = rows.reduce((acc, row) => {
    acc.calls += row.calls
    acc.tokens += row.totalTokens
    acc.prompt += row.promptTokens
    acc.completion += row.completionTokens
    acc.cached += row.cachedTokens
    if (row.identified && !row.subscription) acc.cost += costOf(row, priceFor(row))
    return acc
  }, { calls: 0, tokens: 0, prompt: 0, completion: 0, cached: 0, cost: 0 })
  const hasPricedSource = rows.some(row => row.identified && !row.subscription)
  const hitRate = totals.prompt ? (totals.cached / totals.prompt * 100).toFixed(1) + '%' : '—'
  const latest = rows.length
    ? [...rows].sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0]
    : undefined

  const groups = useMemo(() => {
    const byChannel = new Map<string, { key: string; channel: string; subscription: boolean; rows: TokenLedgerRow[] }>()
    for (const row of rows) {
      const key = JSON.stringify([row.channelKey, row.subscription])
      let group = byChannel.get(key)
      if (!group) {
        group = { key, channel: row.channel, subscription: row.subscription, rows: [] }
        byChannel.set(key, group)
      }
      group.rows.push(row)
    }
    return [...byChannel.values()]
  }, [rows])

  const mediaCorrupt = (() => { try { return readMediaUsageState(localStorage, person).corrupt } catch { return false } })()
  return <div className="qj-usage-ledger" aria-label="Token 累计账">
    {(ledger.corrupt || pricingCorrupt || mediaCorrupt) && <p className="qj-usage-note" role="alert">
      {ledger.corrupt && 'Token 账本数据损坏：原文已保留在备份键，账本暂停写入，不会用空账覆盖。'}
      {pricingCorrupt && '价格数据损坏：原文已保留在备份键，暂停改价写入。'}
      {mediaCorrupt && '媒体用量记录损坏：原文已保留在备份键，该表暂停写入。'}
    </p>}
    <div className="qj-usage-metrics">
      <div><small>累计花费（估算）</small><b>{hasPricedSource ? '≈ ¥' + totals.cost.toFixed(2) : '—'}</b></div>
      <div><small>累计条数</small><b>{fmt(totals.calls)}</b></div>
      <div><small>累计 Token</small><b>{fmt(totals.tokens)}</b></div>
      <div><small>输入 / 输出 / 缓存</small><b>{fmt(totals.prompt)} / {fmt(totals.completion)} / {fmt(totals.cached)}</b></div>
      <div><small>缓存命中</small><b>{hitRate}</b></div>
    </div>

    <div className="qj-usage-recent">
      <small>{latest ? '最近使用' : '当前配置模型'}</small>
      <b title={latest ? latest.channel + ' · ' + latest.model : models[person] || ''}>
        {latest ? latest.channel + ' · ' + latest.model : models[person] || '（未设置）'}
      </b>
    </div>

    <div className="qj-usage-models" key={person}>
      {rows.length === 0 && <p className="qj-usage-note">这个助手还没有带用量记录的消息。</p>}
      {groups.map(group => <section className="qj-usage-source" key={group.key}>
        <h3>{group.channel}{group.subscription ? ' · 订阅' : ''}</h3>
        {group.rows.map(row => {
          const billable = row.identified && !row.subscription
          const p = priceFor(row)
          return <details className="qj-usage-model" key={priceKeyOf(row)}>
            <summary className="qj-usage-model-head">
              <b title={row.channel + ' · ' + row.model}>{row.model}</b>
              <small>{row.calls} 条 · {fmt(row.totalTokens)} Token · 入 {fmt(row.promptTokens)} · 出 {fmt(row.completionTokens)} · 缓存 {fmt(row.cachedTokens)}</small>
              <span className="qj-usage-model-cost">{billable ? '≈ ¥' + costOf(row, p).toFixed(2) : null}</span><QjChevron />
            </summary>
            <div className="qj-usage-details">
              {row.sites.length > 0 && <small>请求站点：{row.sites.join('、')}</small>}
              <small>输入 {fmt(row.promptTokens)} · 输出 {fmt(row.completionTokens)} · 缓存 {fmt(row.cachedTokens)}
                {row.reasoningTokens ? ' · 思考 ' + fmt(row.reasoningTokens) : ''} Token</small>
              {row.lastAt && <small>最近一条：{row.lastAt.slice(0, 16).replace('T', ' ')}</small>}
            </div>
            {billable && <div className="qj-usage-edit"><label className="qj-usage-field">计费方式
              <SoftSelect ariaLabel={'计费方式 ' + row.model} value={p.mode}
                onChange={value => patchPrice(row, { mode: value as Mode })}
                options={[{ value: 'perToken', label: '按量（元 / 千 Token）' }, { value: 'perCall', label: '按次（元 / 次）' }]} />
            </label>
              {p.mode === 'perCall'
                ? <label className="qj-usage-field">单价（元 / 次）<input aria-label={'单价 ' + row.model} type="number" min="0" step="0.0001" value={p.price} onChange={e => patchPrice(row, { price: e.target.value })} /></label>
                : <div className="qj-usage-prices">{([['inputPrice', '输入'], ['outputPrice', '输出'], ['cachePrice', '缓存']] as const).map(([key, label]) =>
                  <label className="qj-usage-field" key={key}>{label}（元 / 千 Token）<input aria-label={label + '单价 ' + row.model} type="number" min="0" step="0.0001"
                    value={p[key] ?? p.price}
                    onChange={e => patchPrice(row, { inputPrice: p.inputPrice ?? p.price, outputPrice: p.outputPrice ?? p.price, cachePrice: p.cachePrice ?? p.price, [key]: e.target.value })} /></label>)}</div>}
              <label className="qj-usage-field">实付总额（元）
                <input type="number" min="0" step="0.01" value={p.amount || ''} placeholder="留空按单价估算" onChange={e => patchPrice(row, { amount: e.target.value })} />
              </label></div>}
          </details>
        })}
      </section>)}
    </div>
    <p className="qj-usage-note">累计账只增不减：删聊天、重新生成、恢复备份都不会让它变小或重复计。订阅只统计 Token。没有记录来源的旧账保留用量，不计入金额。价格只存本机。</p>
  </div>
}
