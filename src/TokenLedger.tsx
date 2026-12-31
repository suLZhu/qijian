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
    <section className="qj-usage-metrics" aria-label="累计概览">
      <div className="qj-usage-hero">
        <div><small>累计 Token · 实报</small><b data-usage-metric="tokens">{fmt(totals.tokens)}</b>
          {!!totals.estimated && <small className="qj-usage-qualifier">另有估算 {fmt(totals.estimated)}</small>}
        </div>
        <div><small>缓存命中率</small><b data-usage-metric="hit">{hitRate}</b></div>
      </div>
      <div className="qj-usage-parts" aria-label="输入 / 输出 / 缓存">
        <div><small>输入</small><b data-usage-metric="input">{fmt(totals.prompt)}</b></div>
        <div><small>输出</small><b data-usage-metric="output">{fmt(totals.completion)}</b></div>
        <div><small>缓存</small><b data-usage-metric="cache">{fmt(totals.cached)}</b></div>
      </div>
      <div className="qj-usage-costs" aria-label="累计花费">
        <div className="qj-usage-cost-columns">
          <div><small>实付</small>{currencyLines.some(([,bucket])=>bucket.hasActual)
            ? currencyLines.filter(([,bucket])=>bucket.hasActual).map(([currency,bucket])=><b key={currency}>{currency}{bucket.actual.toFixed(2)}</b>) : <b>—</b>}</div>
          <div><small>估算</small>{currencyLines.some(([,bucket])=>bucket.hasEstimate)
            ? currencyLines.filter(([,bucket])=>bucket.hasEstimate).map(([currency,bucket])=><b key={currency}>≈ {currency}{bucket.estimate.toFixed(2)}</b>) : <b>{currencyLines.length?'—':costHeadline}</b>}</div>
          <div><small>累计条数</small><b data-usage-metric="calls">{fmt(totals.calls)}</b></div>
        </div>
        {(totals.unknown>0||totals.unpricedRows>0)&&<small className="qj-usage-qualifier">
          {totals.unknown>0&&<span>{fmt(totals.unknown)} 条 Token 未上报</span>}
          {totals.unpricedRows>0&&<span>{totals.unpricedRows} 条明细未设价 / 算不出</span>}
        </small>}
      </div>
    </section>

    <div className="qj-usage-recent">
      <small>{latest ? '最近使用' : '当前配置模型'}</small>
      <b title={latest ? latest.channel + ' · ' + latest.model : models[person] || ''}>
        {latest ? latest.channel + ' · ' + latest.model : models[person] || '（未设置）'}
      </b>
    </div>

    {background && <details className="qj-usage-source qj-usage-fold" key={person+'-background'} aria-label="后台基础设施用量">
      <summary className="qj-usage-fold-head"><span><b>后台基础设施用量（今日）</b><small>{fmt(background.calls)} 次 · {fmt(background.tokens)} Token
        {background.over?' · 已超软上限':''}</small></span><QjChevron/></summary>
      <div className="qj-usage-details qj-usage-background">
        {(background.estimatedTokens>0||background.unknownCalls>0||background.failedCalls>0)&&<small className="qj-usage-qualifier">
          {!!background.estimatedTokens&&<span>估算 {fmt(background.estimatedTokens)}</span>}
          {!!background.unknownCalls&&<span>{fmt(background.unknownCalls)} 条未上报</span>}
          {!!background.failedCalls&&<span>失败 {fmt(background.failedCalls)} 次</span>}
        </small>}
        {background.byTrigger.length ? <div className="qj-usage-background-list">
          <div className="qj-usage-background-row qj-usage-background-label"><span>类别</span><span>次数</span><span>Token（实报）</span></div>
          {background.byTrigger.map(bucket=><div className="qj-usage-background-row" key={bucket.label}>
            <span>{bucket.label}</span><b>{fmt(bucket.calls)}</b><b>{fmt(bucket.tokens)}</b>
            {(bucket.estimatedTokens>0||bucket.unknownCalls>0)&&<small>
              {!!bucket.estimatedTokens&&'估算 '+fmt(bucket.estimatedTokens)}
              {!!bucket.unknownCalls&&' · 未上报 '+fmt(bucket.unknownCalls)}
            </small>}
          </div>)}
        </div>:<small>今日暂无后台用量记录。</small>}
        <details className="qj-usage-budget">
          <summary className="qj-usage-fold-head"><span><b>每日软上限</b><small>{fmt(background.dailyTokens)} Token / 日</small></span><QjChevron/></summary>
          <div className="qj-usage-details">
            <small>只提醒、不拦截；工作流与随机醒不受此限。{background.over?'今日已超限，诊断里有提醒。':''}当前上限 {fmt(readBackgroundBudget(localStorage).dailyTokens)}。</small>
            <label className="qj-usage-field">改软上限（Token/日）
              <span className="qj-usage-budget-controls"><input aria-label="后台软上限" type="number" min="1" step="10000" value={capDraft}
                placeholder={String(background.dailyTokens)} onChange={e => setCapDraft(e.target.value)} />
              <button type="button" onClick={saveCap}>保存</button></span>
            </label>
          </div>
        </details>
      </div>
    </details>}

    <div className="qj-usage-models" key={person}>
      <h3 className="qj-usage-section-title">供应商与模型明细</h3>
      {rows.length === 0 && <p className="qj-usage-note">这个助手还没有带用量记录的消息。</p>}
      {groups.map(group => <details className="qj-usage-source qj-usage-fold" key={group.key}>
        <summary className="qj-usage-fold-head"><span><b>{group.channel}{group.subscription ? ' · 订阅' : ''}</b><small>{group.rows.length} 个模型</small></span><QjChevron/></summary>
        <div className="qj-usage-group-models">
        {group.rows.map(row => {
          const billable = row.identified && !row.subscription
          const p = priceFor(row)
          return <details className="qj-usage-model" key={JSON.stringify([row.channelKey, row.model, row.subscription])}>
            <summary className="qj-usage-model-head">
              <b title={row.channel + ' · ' + row.model}>{row.model}</b>
              <small>{fmt(row.calls)} 条 · {fmt(row.totalTokens)} Token</small>
              <span className="qj-usage-model-cost">{rowCostLabel(row).split('（另有')[0]}</span><QjChevron />
            </summary>
            <div className="qj-usage-details">
              {row.sites.length > 0 && <small>请求站点：{row.sites.join('、')}</small>}
              <div className="qj-usage-parts"><div><small>输入</small><b>{fmt(row.promptTokens)}</b></div><div><small>输出</small><b>{fmt(row.completionTokens)}</b></div><div><small>缓存</small><b>{fmt(row.cachedTokens)}</b></div></div>
              <small>{rowCostLabel(row)}{row.reasoningTokens ? ' · 思考 ' + fmt(row.reasoningTokens) + ' Token' : ''}
                {(row.unknownCalls || 0) > 0 ? ' · 未上报 ' + fmt(row.unknownCalls || 0) + ' 条' : ''}
                {(row.estimatedTokens || 0) > 0 ? ' · 估算 ' + fmt(row.estimatedTokens || 0) : ''}
                {(row.cacheUnknownCalls || 0) > 0 ? ' · 缓存未上报 ' + fmt(row.cacheUnknownCalls || 0) + ' 条' : ''}</small>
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
        </div>
      </details>)}
    </div>
    <details className="qj-usage-explainer"><summary>统计口径 <QjChevron/></summary><p className="qj-usage-note">订阅只计 Token。累计用量不随删除聊天减少，缺少来源的旧账不计金额。</p></details>
  </div>
}
