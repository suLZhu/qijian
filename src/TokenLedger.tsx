import { readMediaUsage, readMediaUsageState, MEDIA_USAGE_CHANGED } from './usageLedger.mjs'
import { recordUserNotice } from './safeMode.mjs'
import {
  foldTokenLedgerStockAsync, loadTokenLedger, tokenLedgerRows,
  TOKEN_LEDGER_CHANGED, type TokenLedgerRow,
} from './tokenLedger.mjs'
import {
  loadLedgerPricing, lookupLedgerPrice, saveLedgerPrice, priceCost, isPriced,
  type LedgerPrice, type LedgerPricing,
} from './ledgerPricing.mjs'
import { backgroundUsageToday, readBackgroundBudget, writeBackgroundBudget } from './backgroundBudget.mjs'
import { vendorBalanceConfig } from './relayMonitor.mjs'
import { useEffect, useMemo, useState } from 'react'
import { localAgentUsageMessages } from './localAgentRuns.mjs'
import { SoftSelect } from './SoftSelect'
import { QjChevron } from './icons'
import './TokenLedger.css'

// Token 累计账（226）：按助手（顶部切换）+ 渠道 + 模型只增累计，
// 无本日/本周/本月周期。价格走唯一价格源（ledgerPricing），与聊天
// Token 面板、中转账本共读共写；实付与估算分开列、币种分开、
// 未设价/未上报明说，不冒充 0（修39/40）。账随瘦备份走（补29）。
type Conv = { id?: string; messages?: unknown[] }
type VendorLike = { id: string; name: string; endpoint?: string; builtin?: boolean; balance?: unknown; subscription?: unknown }

const fmt = (n: number) => n.toLocaleString('zh-CN')
let lastStockFoldAt = 0

export function TokenLedgerPage({ person, conversations, models, vendors }: {
  person: string
  conversations: Record<string, Conv[]>
  models: Record<string, string>
  vendors?: VendorLike[]
}) {
  const [pricingState, setPricingState] = useState(() => loadLedgerPricing(localStorage))
  const pricing: LedgerPricing = pricingState.pricing
  const [foldError, setFoldError] = useState('')
  const [priceError, setPriceError] = useState('')
  const [budgetTick, setBudgetTick] = useState(0)
  // 页面先读缓存账本立即渲染；存量折算分片在后台跑（31）。
  const [ledger, setLedger] = useState(() => {
    try { return loadTokenLedger(localStorage) } catch { return { version: 1 as const, migratedAt: '', rows: {}, seen: [] } }
  })
  useEffect(() => {
    let alive = true
    const bump = () => {
      try { const next = loadTokenLedger(localStorage); setLedger({ ...next, rows: { ...next.rows } }) } catch { /* ignore */ }
      setBudgetTick(v => v + 1)
    }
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
        if (!result.corrupt) lastStockFoldAt = Date.now()
        if (alive) { setLedger({ ...result.ledger, rows: { ...result.ledger.rows } }); setFoldError('') }
      }).catch(error => {
        // 折算失败明示（修43），不静默当零用量。
        if (alive) setFoldError('存量用量折算失败，账面可能少算：' + (error instanceof Error ? error.message : String(error)))
      })
    }
    return () => {
      alive = false
      window.removeEventListener(TOKEN_LEDGER_CHANGED, bump)
      window.removeEventListener(MEDIA_USAGE_CHANGED, bump)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rows = useMemo(() => tokenLedgerRows(ledger, person), [ledger, person])

  // 供应商估算单价作最后兜底（删6）：统一价格源没设价时按次估算。
  const vendorEstimate = (row: TokenLedgerRow): LedgerPrice | undefined => {
    const vendor = (vendors || []).find(v => v.id === row.channelKey)
    if (!vendor) return undefined
    const config = vendorBalanceConfig(vendor as never)
    return config.estimatePerCall > 0
      ? { mode: 'perCall', price: String(config.estimatePerCall), currency: config.currency }
      : undefined
  }
  const priceFor = (row: TokenLedgerRow): LedgerPrice =>
    lookupLedgerPrice(pricing, person, row.channelKey, row.model, row.subscription)
    || vendorEstimate(row)
    || { mode: 'perToken', price: '', currency: '¥' }
  const patchPrice = (row: TokenLedgerRow, next: Partial<LedgerPrice>) => {
    if (pricingState.corrupt) { setPriceError('价格数据损坏，原文已保留，改价未保存。'); return }
    const merged = { ...priceFor(row), ...next }
    try {
      const saved = saveLedgerPrice(localStorage, pricing, person, row.channelKey, row.model, row.subscription, merged)
      setPricingState({ pricing: saved, corrupt: false })
      setPriceError('')
    } catch (error) {
      // 写盘失败回滚乐观上屏并明示（修43）。
      setPriceError('价格未能保存，本次修改没有落盘：' + (error instanceof Error ? error.message : String(error)))
      recordUserNotice('Token 价格未能保存：' + (error instanceof Error ? error.message : String(error)), '存储落盘')
    }
  }

  const totals = rows.reduce((acc, row) => {
    acc.calls += row.calls
    acc.tokens += row.totalTokens
    acc.prompt += row.promptTokens
    acc.completion += row.completionTokens
    acc.cached += row.cachedTokens
    acc.unknown += row.unknownCalls || 0
    acc.estimated += row.estimatedTokens || 0
    if (row.identified && !row.subscription) {
      const priced = priceCost(priceFor(row), row)
      if (!priced) acc.unpricedRows++
      else {
        const bucket = acc.byCurrency[priced.currency] ||= { actual: 0, estimate: 0, hasActual: false, hasEstimate: false }
        if (priced.kind === 'actual') { bucket.actual += priced.cost; bucket.hasActual = true }
        else { bucket.estimate += priced.cost; bucket.hasEstimate = true }
      }
    }
    return acc
  }, {
    calls: 0, tokens: 0, prompt: 0, completion: 0, cached: 0, unknown: 0, estimated: 0,
    unpricedRows: 0,
    byCurrency: {} as Record<string, { actual: number; estimate: number; hasActual: boolean; hasEstimate: boolean }>,
  })
  const hitRate = totals.prompt ? (totals.cached / totals.prompt * 100).toFixed(1) + '%' : '—'
  const latest = rows.length
    ? [...rows].sort((a, b) => b.lastAt.localeCompare(a.lastAt))[0]
    : undefined
  const currencyLines = Object.entries(totals.byCurrency)
  const costHeadline = currencyLines.length
    ? currencyLines.map(([currency, bucket]) => [
        bucket.hasActual ? '实付 ' + currency + bucket.actual.toFixed(2) : '',
        bucket.hasEstimate ? '估算 ≈ ' + currency + bucket.estimate.toFixed(2) : '',
      ].filter(Boolean).join(' · ')).join('；')
    : (rows.some(row => row.identified && !row.subscription) ? '未设价' : '—')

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
  // 后台基础设施今日账 + 软上限（补28）：只看账、超限提醒，不拦表达。
  const background = useMemo(() => {
    void budgetTick
    try { return backgroundUsageToday(localStorage, person) } catch { return null }
  }, [person, budgetTick])
  const [capDraft, setCapDraft] = useState('')
  const saveCap = () => {
    const cap = Number(capDraft)
    if (!Number.isFinite(cap) || cap <= 0) { setPriceError('软上限要填正数 Token。'); return }
    try {
      writeBackgroundBudget(localStorage, { dailyTokens: Math.floor(cap) })
      setCapDraft(''); setPriceError(''); setBudgetTick(v => v + 1)
    } catch (error) {
      setPriceError('软上限未能保存：' + (error instanceof Error ? error.message : String(error)))
    }
  }

  const rowCostLabel = (row: TokenLedgerRow) => {
    if (row.subscription) return '订阅 · 只计 Token'
    if (!row.identified) return '未记录来源 · 不计价'
    const price = priceFor(row)
    if (!isPriced(price)) return '未设价'
    const priced = priceCost(price, row)
    if (!priced) return '算不出（分项未上报/未设全）'
    const partial = (row.unknownCalls || 0) > 0 && priced.kind === 'estimate' && price.mode === 'perToken'
      ? '（另有 ' + row.unknownCalls + ' 条未上报）' : ''
    return (priced.kind === 'actual' ? '实付 ' : '≈ ') + priced.currency + priced.cost.toFixed(2) + partial
  }

  return <div className="qj-usage-ledger" aria-label="Token 累计账">
    {(ledger.corrupt || ledger.mergeUncertain || pricingState.corrupt || mediaCorrupt || foldError || priceError) && <p className="qj-usage-note" role="alert">
      {ledger.corrupt && 'Token 账本数据损坏：原文已保留在备份键，账本暂停写入，不会用空账覆盖。'}
      {ledger.mergeUncertain && '旧备份账目存在分叉或已裁剪的去重记录，无法复算交集；当前累计可能偏低，不是精确总量。'}
      {pricingState.corrupt && '价格数据损坏：原文已保留在备份键，暂停改价写入。'}
      {mediaCorrupt && '媒体用量记录损坏：原文已保留在备份键，该表暂停写入。'}
      {foldError}
      {priceError}
    </p>}
    <div className="qj-usage-metrics">
      <div><small>累计花费（实付/估算分开）</small><b>{costHeadline}{totals.unpricedRows ? ' · ' + totals.unpricedRows + ' 行未设价/算不出' : ''}</b></div>
      <div><small>累计条数</small><b>{fmt(totals.calls)}{totals.unknown ? '（' + fmt(totals.unknown) + ' 条未上报 Token）' : ''}</b></div>
      <div><small>累计 Token（实报）</small><b>{fmt(totals.tokens)}{totals.estimated ? ' · 估算 ' + fmt(totals.estimated) : ''}</b></div>
      <div><small>输入 / 输出 / 缓存</small><b>{fmt(totals.prompt)} / {fmt(totals.completion)} / {fmt(totals.cached)}</b></div>
      <div><small>缓存命中</small><b>{hitRate}</b></div>
    </div>

    <div className="qj-usage-recent">
      <small>{latest ? '最近使用' : '当前配置模型'}</small>
      <b title={latest ? latest.channel + ' · ' + latest.model : models[person] || ''}>
        {latest ? latest.channel + ' · ' + latest.model : models[person] || '（未设置）'}
      </b>
    </div>

    {background && <section className="qj-usage-source" aria-label="后台基础设施用量">
      <h3>后台基础设施用量（今日）</h3>
      <div className="qj-usage-details">
        <small>夜梦/主页短语/追问判断/查岗晚安/向量/翻译等后台活：{background.calls} 次 · 实报 {fmt(background.tokens)} Token
          {background.estimatedTokens ? ' · 估算 ' + fmt(background.estimatedTokens) : ''}
          {background.unknownCalls ? ' · ' + background.unknownCalls + ' 条未上报' : ''}
          {background.failedCalls ? ' · 失败 ' + background.failedCalls + ' 次' : ''}</small>
        {background.byTrigger.map(bucket => <small key={bucket.label}>{bucket.label}：{bucket.calls} 次 · {fmt(bucket.tokens)} Token
          {bucket.estimatedTokens ? ' · 估算 ' + fmt(bucket.estimatedTokens) : ''}
          {bucket.unknownCalls ? ' · 未上报 ' + bucket.unknownCalls : ''}</small>)}
        <small>每日软上限 {fmt(background.dailyTokens)} Token（只提醒不拦，工作流/随机醒不受此限）
          {background.over ? ' · 今日已超限，诊断里有提醒' : ''}。当前上限 {fmt(readBackgroundBudget(localStorage).dailyTokens)}。</small>
        <label className="qj-usage-field">改软上限（Token/日）
          <span><input aria-label="后台软上限" type="number" min="1" step="10000" value={capDraft}
            placeholder={String(background.dailyTokens)} onChange={e => setCapDraft(e.target.value)} />
          <button type="button" onClick={saveCap}>保存</button></span>
        </label>
      </div>
    </section>}

    <div className="qj-usage-models" key={person}>
      {rows.length === 0 && <p className="qj-usage-note">这个助手还没有带用量记录的消息。</p>}
      {groups.map(group => <section className="qj-usage-source" key={group.key}>
        <h3>{group.channel}{group.subscription ? ' · 订阅' : ''}</h3>
        {group.rows.map(row => {
          const billable = row.identified && !row.subscription
          const p = priceFor(row)
          return <details className="qj-usage-model" key={JSON.stringify([row.channelKey, row.model, row.subscription])}>
            <summary className="qj-usage-model-head">
              <b title={row.channel + ' · ' + row.model}>{row.model}</b>
              <small>{row.calls} 条 · {fmt(row.totalTokens)} Token · 入 {fmt(row.promptTokens)} · 出 {fmt(row.completionTokens)} · 缓存 {fmt(row.cachedTokens)}
                {(row.unknownCalls || 0) > 0 ? ' · 未上报 ' + row.unknownCalls + ' 条' : ''}
                {(row.estimatedTokens || 0) > 0 ? ' · 估算 ' + fmt(row.estimatedTokens || 0) : ''}</small>
              <span className="qj-usage-model-cost">{rowCostLabel(row)}</span><QjChevron />
            </summary>
            <div className="qj-usage-details">
              {row.sites.length > 0 && <small>请求站点：{row.sites.join('、')}</small>}
              <small>输入 {fmt(row.promptTokens)} · 输出 {fmt(row.completionTokens)} · 缓存 {fmt(row.cachedTokens)}
                {row.reasoningTokens ? ' · 思考 ' + fmt(row.reasoningTokens) : ''} Token
                {(row.cacheUnknownCalls || 0) > 0 ? ' · 缓存未上报 ' + row.cacheUnknownCalls + ' 条' : ''}</small>
              {row.lastAt && <small>最近一条：{row.lastAt.slice(0, 16).replace('T', ' ')}</small>}
            </div>
            {billable && <div className="qj-usage-edit"><label className="qj-usage-field">计费方式
              <SoftSelect ariaLabel={'计费方式 ' + row.model} value={p.mode}
                onChange={value => patchPrice(row, { mode: value as LedgerPrice['mode'] })}
                options={[{ value: 'perToken', label: '按量（每千 Token）' }, { value: 'perCall', label: '按次（每次）' }]} />
            </label>
              <label className="qj-usage-field">币种
                <SoftSelect ariaLabel={'币种 ' + row.model} value={p.currency || '¥'}
                  onChange={value => patchPrice(row, { currency: value })}
                  options={[{ value: '¥', label: '¥ 人民币' }, { value: '$', label: '$ 美元' }]} />
              </label>
              {p.mode === 'perCall'
                ? <label className="qj-usage-field">单价（{p.currency || '¥'} / 次）<input aria-label={'单价 ' + row.model} type="number" min="0" step="0.0001" value={p.price} placeholder="未设价" onChange={e => patchPrice(row, { price: e.target.value })} /></label>
                : <div className="qj-usage-prices">{([['inputPrice', '输入'], ['outputPrice', '输出'], ['cachePrice', '缓存']] as const).map(([key, label]) =>
                  <label className="qj-usage-field" key={key}>{label}（{p.currency || '¥'} / 千 Token）<input aria-label={label + '单价 ' + row.model} type="number" min="0" step="0.0001"
                    value={p[key] ?? p.price} placeholder={key === 'cachePrice' ? '留空同输入' : '未设价'}
                    onChange={e => patchPrice(row, { inputPrice: p.inputPrice ?? p.price, outputPrice: p.outputPrice ?? p.price, cachePrice: p.cachePrice ?? p.price, [key]: e.target.value })} /></label>)}</div>}
              <label className="qj-usage-field">实付总额（{p.currency || '¥'}，与估算分开列）
                <input type="number" min="0" step="0.01" value={p.amount || ''} placeholder="留空按单价估算" onChange={e => patchPrice(row, { amount: e.target.value })} />
              </label></div>}
          </details>
        })}
      </section>)}
    </div>
    <p className="qj-usage-note">累计账只增不减：删聊天、重新生成、恢复备份不会让它变小；不能精确合并的旧分叉账会明确标记下界；账随瘦备份走（面板令牌不进包）。订阅只统计 Token。没有记录来源的旧账保留用量，不计入金额。价格与聊天面板、中转账本共用一份。</p>
  </div>
}
