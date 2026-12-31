import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {useFailureNotice} from './useFailureNotice'
import {fetchVendorBalance,vendorBalanceConfig} from './relayMonitor.mjs'
import {readMediaUsageState,ledgerCallRows,readLegacyRelayRecords,USAGE_KIND_LABEL,MEDIA_USAGE_CHANGED} from './usageLedger.mjs'
import {loadLedgerPricing} from './ledgerPricing.mjs'
import {localAgentUsageMessages} from './localAgentRuns.mjs'
import {
  groupLedgerSites,readRelayLedger,writeRelayLedger,ledgerSiteConfig,withLedgerSiteConfig,
  applyQueryResult,manualBalanceResult,mergeSiteBalances,summarizeLedgerCosts,filterLedgerCalls,
  fetchPanelAccount,fetchSiteLogs,isLowBalance,relayLedgerFailureText,applyLedgerEstimates,
  type LedgerSite,type MergedSiteBalances,type SiteLogRow,type LedgerMethod,
} from './relayLedger.mjs'
import {normalizeVendors,type Vendor} from './vendors.mjs'
import {directModelFetch} from './nativeSystem.mjs'
import {openInAppBrowser} from './openWebPage.mjs'
import {IconLedger,IconRefresh,QjChevron} from './icons'
import {PaperPanel} from './WindowHome'
import {SoftSelect} from './SoftSelect'
import {DateSelect} from './DateSelect'
import {MaskedInput} from './MaskedInput'
import './RelayBalanceWidget.css'
import {PhoneObjectIcon} from './PhoneObjectIcon'

// 中转账本（公共小手机底栏末位，两位助手共用）：
// - 自动关联已配置供应商按站点分组，余额按需查；本地调用记录复用
//   usageLedger 真实字段（与余额监控解耦），模型管理只留接口配置。
// - 三种查询：模型 Key / 面板访问令牌+用户 ID / 手动记录。账户余额、
//   Key 额度、订阅额度分开标注，Key 不限额不等于账户有钱。
// - 点开才查（按需刷新不轮询），失败保留上次成功结果与时间。
// - 站点账单走面板令牌读 /api/log/self，真实扣费只认消费行，充值/
//   退款/错误按类型分开；栖间调用是 usage 记录，估算与账户变化分开、
//   各币种分开，缺失字段显示「未提供」不填假数。
const VENDORS_KEY='ai-home.vendors'
const SOURCE_LABEL:Record<string,string>={account:'账户余额',token:'Key 额度',billing:'账单额度',manual:'手动记录'}
const METHOD_LABEL:Record<LedgerMethod,string>={key:'模型 Key 查询',panel:'面板令牌查询',manual:'手动记录'}
const LOG_CATEGORY_LABEL:Record<string,string>={consume:'消费',topup:'充值',refund:'退款',error:'错误',manage:'管理',system:'系统',unknown:'未提供类型'}

function readVendors():{vendors:Vendor[];error:string}{
  try{
    const raw=localStorage.getItem(VENDORS_KEY)
    return {vendors:raw?normalizeVendors(JSON.parse(raw)):[],error:''}
  }catch{return {vendors:[],error:'供应商配置读不出来，账本暂时关联不到站点（不是没有调用）。'}}
}
const money=(currency:string,value:number)=>currency+value.toFixed(2)
const timeOf=(iso?:string|null)=>iso?new Date(iso).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):''
const numOr=(v:number|null|undefined)=>v===null||v===undefined?'未提供':String(v)

type SiteLogsState={rows:SiteLogRow[];total:number;page:number;pages:number;busy?:boolean;error?:string}

export function RelayBalanceWidget({dock=false,assistants=[],conversationsByAssistant={}}:{dock?:boolean;assistants?:{id:string;name:string}[];conversationsByAssistant?:Record<string,unknown[]>}){
  const [revision,setRevision]=useState(0)
  const [open,setOpen]=useState(false)
  const [vendors,setVendors]=useState<Vendor[]>([])
  const [vendorsError,setVendorsError]=useState('')
  const [ledger,setLedger]=useState(()=>readRelayLedger(localStorage))
  const [writeError,setWriteError]=useFailureNotice('中转账本')
  const [merged,setMerged]=useState<Record<string,MergedSiteBalances>>({})
  const [busyIds,setBusyIds]=useState<Set<string>>(new Set())
  const [expandedId,setExpandedId]=useState('')
  const [tab,setTab]=useState<'site'|'local'>('local')
  const [assistantFilter,setAssistantFilter]=useState('')
  const [modelFilter,setModelFilter]=useState('')
  const [fromDate,setFromDate]=useState('')
  const [toDate,setToDate]=useState('')
  const [localPage,setLocalPage]=useState(1)
  const [siteLogs,setSiteLogs]=useState<Record<string,SiteLogsState>>({})
  const querying=useRef<Set<string>>(new Set())
  const logSeq=useRef<Map<string,number>>(new Map())

  useEffect(()=>{
    const onChange=()=>setRevision(v=>v+1)
    window.addEventListener(MEDIA_USAGE_CHANGED,onChange)
    window.addEventListener('storage',onChange)
    return ()=>{
      window.removeEventListener(MEDIA_USAGE_CHANGED,onChange)
      window.removeEventListener('storage',onChange)
    }
  },[])

  // 关闭时不读全表不算（修42）；打开才三源合并（并17）：聊天消息
  // usage + media + agent 运行 + 旧中转记录，按 id 去重，估算按
  // 唯一价格源/供应商估算单价算，未知明说未提供。
  const recordsState=useMemo(()=>{
    if(!open)return {rows:[],error:''}
    try{
      const mediaByAssistant:Record<string,unknown[]>={}
      const agentByAssistant:Record<string,{usage?:unknown;runId?:string}[]>={}
      const errors:string[]=[]
      for(const a of assistants){
        const media=readMediaUsageState(localStorage,a.id)
        mediaByAssistant[a.id]=media.rows
        if(media.corrupt)errors.push(a.name+' 的媒体用量记录损坏，原文已保留，该部分暂时看不到。')
        try{agentByAssistant[a.id]=localAgentUsageMessages(a.id)}catch{agentByAssistant[a.id]=[]}
      }
      const legacy=readLegacyRelayRecords(localStorage)
      if(legacy.corrupt)errors.push('旧中转记录损坏，原文已保留，旧账户变化暂时看不到。')
      const rows=ledgerCallRows({conversationsByAssistant,mediaByAssistant,agentByAssistant,legacyRecords:legacy.rows,vendors})
      const {pricing}=loadLedgerPricing(localStorage)
      return {rows:applyLedgerEstimates(rows,{pricing,vendors}),error:errors.join(' ')}
    }catch(error){
      return {rows:[],error:'本地调用记录读不出来（不是没有调用）：'+(error instanceof Error?error.message:String(error))}
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[revision,open,vendors,assistants,conversationsByAssistant])
  const records=recordsState.rows
  const sites=useMemo(()=>open?groupLedgerSites(vendors,records):[],[open,vendors,records])
  // 归属只算一次（并19）：统计与列表共用 site.recordIds。
  const recordsBySite=useMemo(()=>{
    const byId=new Map(records.map(row=>[row.id,row]))
    return new Map(sites.map(site=>[site.id,site.recordIds.map(id=>byId.get(id)).filter(Boolean)]))
  },[sites,records])
  // 低余额只认设了阈值、账户/手动来源、且不是查询失败后的旧值（修41）。
  const siteLow=(siteId:string,shown:{remaining:number;source?:string;stale?:boolean}|null)=>{
    if(!shown||shown.stale)return false
    if(!['account','manual','billing'].includes(shown.source||''))return false
    return isLowBalance(shown.remaining,ledgerSiteConfig(ledger,siteId).lowThreshold)
  }
  const hasLow=Object.entries(ledger.sites||{}).some(([siteId,config])=>
    !config.lastError&&siteLow(siteId,config.lastSuccess?{remaining:config.lastSuccess.remaining,source:config.lastSuccess.source}:null))
  const siteBalanceAllowed=(site:LedgerSite)=>site.kind==='relay'&&!site.recordOnly&&site.vendors.some(v=>v.balanceEnabled)
  // Visibility only: use the same grouped usage records and the existing cost
  // aggregation; never filter the authoritative call history or delete a vendor.
  const siteCosts=useMemo(()=>new Map(sites.map(site=>[site.id,summarizeLedgerCosts(recordsBySite.get(site.id)||[])])),[sites,recordsBySite])
  const todayCount=(site:LedgerSite)=>siteCosts.get(site.id)?.currencies.reduce((n,c)=>n+c.today.calls,0)||0
  const monitored=sites.filter(siteBalanceAllowed)
  const usedToday=sites.filter(site=>!siteBalanceAllowed(site)&&todayCount(site)>0)
  const otherSites=sites.filter(site=>!siteBalanceAllowed(site)&&todayCount(site)===0)

  const saveConfig=useCallback((siteId:string,patch:Parameters<typeof withLedgerSiteConfig>[2])=>{
    setLedger(prev=>{
      const next=withLedgerSiteConfig(prev,siteId,patch)
      // 写不进（损坏守卫/残留 journal/配额）不假装已保存：保留旧
      // 账面并明示，配置没有落盘。
      if(!writeRelayLedger(localStorage,next)){
        setWriteError('账本配置未能保存（数据损坏保护、恢复未完成或存储空间不足），本次修改没有落盘。')
        return prev
      }
      setWriteError('')
      return {...next,corrupt:prev.corrupt}
    })
  },[])

  const querySite=useCallback(async(site:LedgerSite,ledgerNow=ledger)=>{
    if(site.kind!=='relay'||querying.current.has(site.id))return
    const config=ledgerSiteConfig(ledgerNow,site.id)
    // 余额开关真闸（修41）：供应商里关了「允许中转账本查这家余额」，
    // 这里就不发请求（手动填的不发请求，不受影响）。
    if(config.method!=='manual'&&!site.vendors.some(v=>v.balanceEnabled))return
    querying.current.add(site.id)
    setBusyIds(prev=>new Set(prev).add(site.id))
    try{
      let inputs:Parameters<typeof mergeSiteBalances>[0]=[]
      if(config.method==='manual'){
        const manual=manualBalanceResult(config)
        inputs=manual?[manual]:[{ok:false,reason:'parse'}]
      }else if(config.method==='panel'){
        const allowedIds=site.vendors.filter(v=>v.balanceEnabled).map(v=>v.vendorId)
        const vendor=vendors.find(v=>allowedIds.includes(v.id))
        const result=vendor
          ?await fetchPanelAccount({vendor,panelToken:config.panelToken,panelUserId:config.panelUserId,fetchImpl:directModelFetch as any,timeoutMs:6000})
          :{ok:false as const,reason:'no-panel' as const}
        inputs=[result]
      }else{
        const allowedIds=new Set(site.vendors.filter(v=>v.balanceEnabled).map(v=>v.vendorId))
        inputs=await Promise.all(site.keys.filter(key=>allowedIds.has(key.vendorId)).map(async key=>{
          const vendor=vendors.find(v=>v.id===key.vendorId)
          if(!vendor)return {ok:false,reason:'no-key',vendorId:key.vendorId,keyId:key.keyId}
          const result=await fetchVendorBalance({vendor,key:key.keyForQuery,fetchImpl:directModelFetch as any,timeoutMs:6000,probe:true,force:true})
          return {...result,vendorId:key.vendorId,keyId:key.keyId}
        }))
        if(!inputs.length)inputs=[{ok:false,reason:'no-key'}]
      }
      const result=mergeSiteBalances(inputs,config.mergeConfirmed)
      setMerged(prev=>({...prev,[site.id]:result}))
      const primary=result.remaining!==null
        ?{ok:true,remaining:result.remaining,currency:result.currency||config.manualCurrency,source:result.balances[0]?.source||'account'}
        :result.tokenQuotas.length
          ?{ok:true,remaining:result.tokenQuotas[0].remaining,currency:result.tokenQuotas[0].currency,source:'token' as const}
          :{ok:false,reason:result.failures[0]?.reason||'parse',status:result.failures[0]?.status??undefined}
      setLedger(prev=>{
        const next=withLedgerSiteConfig(prev,site.id,applyQueryResult(ledgerSiteConfig(prev,site.id),primary))
        if(!writeRelayLedger(localStorage,next)){
          setWriteError('余额已查到，但结果未能保存（数据损坏保护、恢复未完成或存储空间不足），下次打开仍是上次结果。')
          return prev
        }
        setWriteError('')
        return {...next,corrupt:prev.corrupt}
      })
    }finally{
      querying.current.delete(site.id)
      setBusyIds(prev=>{const next=new Set(prev);next.delete(site.id);return next})
    }
  },[ledger,vendors])

  const refreshAll=useCallback(async()=>{
    const {vendors:fresh,error}=readVendors()
    setVendors(fresh);setVendorsError(error)
    const freshLedger=readRelayLedger(localStorage)
    setLedger(freshLedger)
    const list=groupLedgerSites(fresh,records).filter(site=>site.kind==='relay'&&!site.recordOnly&&site.vendors.some(v=>v.balanceEnabled))
    await Promise.all(list.map(site=>querySite(site,freshLedger)))
  },[querySite,records])

  useEffect(()=>{
    if(open)void refreshAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[open])

  const loadSiteLogs=useCallback(async(site:LedgerSite,page=1)=>{
    const seq=(logSeq.current.get(site.id)||0)+1
    logSeq.current.set(site.id,seq)
    const isCurrent=()=>logSeq.current.get(site.id)===seq
    const config=ledgerSiteConfig(ledger,site.id)
    const allowedIds=site.vendors.filter(v=>v.balanceEnabled).map(v=>v.vendorId)
    const vendor=vendors.find(v=>allowedIds.includes(v.id))
    if(!allowedIds.length){
      if(isCurrent())setSiteLogs(prev=>({...prev,[site.id]:{rows:[],total:0,page:1,pages:1,
        error:'这家的余额查询已关闭（在模型管理供应商配置里开），站点账单不查；「栖间调用」本地记录照常可看。'}}))
      return
    }
    if(!vendor||!config.panelToken||!config.panelUserId){
      if(isCurrent())setSiteLogs(prev=>({...prev,[site.id]:{rows:[],total:0,page:1,pages:1,
        error:'站点账单要面板访问令牌＋用户 ID 才能读（在下面配置里填）；没填也能看「栖间调用」本地记录。'}}))
      return
    }
    setSiteLogs(prev=>({...prev,[site.id]:{rows:prev[site.id]?.rows||[],total:prev[site.id]?.total||0,page,pages:prev[site.id]?.pages||1,busy:true}}))
    const result=await fetchSiteLogs({vendor,panelToken:config.panelToken,panelUserId:config.panelUserId,
      fetchImpl:directModelFetch as any,timeoutMs:8000,page,pageSize:20,
      startTs:fromDate?Math.floor(Date.parse(fromDate)/1000):undefined,
      endTs:toDate?Math.floor(Date.parse(toDate+'T23:59:59')/1000):undefined,
      model:modelFilter||undefined})
    // 筛选/切换/翻页连发时旧响应不覆盖新结果。
    if(!isCurrent())return
    setSiteLogs(prev=>({...prev,[site.id]:result.ok
      ?{rows:result.rows,total:result.total,page:result.page,pages:result.pages}
      :{rows:[],total:0,page:1,pages:1,error:relayLedgerFailureText(result)+' 站点没给账单时，栖间本地记录照常可看。'}}))
  },[ledger,vendors,fromDate,toDate,modelFilter])

  // 展开站点、切到站点账单、改模型/日期筛选都重查第一页；旧响应由
  // loadSiteLogs 的序号守卫丢弃，不覆盖新筛选结果。
  useEffect(()=>{
    if(!open||tab!=='site'||!expandedId)return
    const site=sites.find(item=>item.id===expandedId)
    if(site)void loadSiteLogs(site,1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[open,tab,expandedId,modelFilter,fromDate,toDate,
    expandedId?ledgerSiteConfig(ledger,expandedId).panelToken+'|'+ledgerSiteConfig(ledger,expandedId).panelUserId:''])

  const assistantName=(id:string)=>assistants.find(a=>a.id===id)?.name||(id?'未记录':'未记录')

  const renderDetail=(site:LedgerSite)=>{
    const config=ledgerSiteConfig(ledger,site.id)
    const result=merged[site.id]
    const costs=siteCosts.get(site.id)||summarizeLedgerCosts([])
    const local=filterLedgerCalls(records,{recordIds:site.recordIds,assistantId:assistantFilter||undefined,
      model:modelFilter||undefined,from:fromDate||undefined,to:toDate||undefined,page:localPage,pageSize:10})
    const logs=siteLogs[site.id]
    return <div className="relay-ledger-detail">
      {result&&result.separate.length>1&&<p className="relay-balance-reason">
        多把 Key 查到不同账户余额，未确认归属前不合并：{result.separate.map(b=>money(b.currency,b.remaining)).join(' / ')}。确认是同一账户后在配置里勾「同账户合并」。</p>}
      {result&&result.tokenQuotas.length>0&&<p className="relay-balance-reason">
        Key 剩余额度：{result.tokenQuotas.map(b=>money(b.currency,b.remaining)).join(' / ')}（这不是账户余额）。</p>}
      {result&&result.unlimitedTokenCount>0&&<p className="relay-balance-reason">
        {result.unlimitedTokenCount} 把 Key 不限额——只说明 Key 没设上限，不等于账户余额无限，账户没钱照样扣不动。</p>}
      {config.method==='manual'&&config.manualBalance!==null&&<p className="relay-balance-reason">手动余额：{money(config.manualCurrency,config.manualBalance)}</p>}
      <div className="relay-ledger-stats">
        {costs.currencies.length===0?<span>本地暂无调用记录</span>:costs.currencies.map(c=><div key={c.currency} className="relay-ledger-stat-row">
          <span>{c.currency||'未提供币种'}</span>
          <span>今日 {c.today.estimateCalls>0?'估算 '+money(c.currency,c.today.estimateCost):'估算未提供'}{c.today.unknownCalls>0?'（'+c.today.unknownCalls+' 条未知）':''}{c.today.accountChangeCalls>0?' · 账户变化 '+money(c.currency,c.today.accountChange):''}</span>
          <span>近七天 {c.last7Days.estimateCalls>0?'估算 '+money(c.currency,c.last7Days.estimateCost):'估算未提供'}{c.last7Days.unknownCalls>0?'（'+c.last7Days.unknownCalls+' 条未知）':''}{c.last7Days.accountChangeCalls>0?' · 账户变化 '+money(c.currency,c.last7Days.accountChange):''}</span>
          <span>本月 {c.month.estimateCalls>0?'估算 '+money(c.currency,c.month.estimateCost):'估算未提供'}{c.month.unknownCalls>0?'（'+c.month.unknownCalls+' 条未知）':''}{c.month.accountChangeCalls>0?' · 账户变化 '+money(c.currency,c.month.accountChange):''}</span>
          <span>调用 {c.month.calls} 次（本月）{c.month.subscriptionCalls>0?' · 订阅 '+c.month.subscriptionCalls+' 次只计 Token':''}</span>
        </div>)}
      </div>
      <div className="relay-ledger-filters">
        <SoftSelect ariaLabel="按助手筛选" value={assistantFilter} onChange={v=>{setAssistantFilter(v);setLocalPage(1)}}
          options={[{value:'',label:'全部助手'},...assistants.map(a=>({value:a.id,label:a.name}))]}/>
        <input aria-label="按模型筛选" placeholder="模型" value={modelFilter}
          onChange={e=>{setModelFilter(e.target.value);setLocalPage(1)}}/>
        <DateSelect label="开始日期" value={fromDate} onChange={v=>{setFromDate(v);setLocalPage(1)}}/>
        <DateSelect label="结束日期" value={toDate} onChange={v=>{setToDate(v);setLocalPage(1)}}/>
      </div>
      <div className="relay-ledger-tabs" role="tablist" aria-label="使用记录">
        <button type="button" role="tab" aria-selected={tab==='site'} disabled={!siteBalanceAllowed(site)}
          title={!siteBalanceAllowed(site)?'余额查询未开启，仅可看栖间调用':undefined}
          onClick={()=>{setTab('site');void loadSiteLogs(site,1)}}>站点账单</button>
        <button type="button" role="tab" aria-selected={tab==='local'}
          onClick={()=>setTab('local')}>栖间调用</button>
      </div>
      {tab==='site'&&siteBalanceAllowed(site)?<div className="relay-balance-logs">
        {logs?.busy&&<p className="relay-balance-reason">正在读站点账单…</p>}
        {logs?.error&&<p className="relay-balance-reason">{logs.error}</p>}
        {logs&&!logs.busy&&!logs.error&&logs.rows.length===0&&<p className="relay-balance-reason">站点账单暂无记录。</p>}
        {logs?.rows.map((row,i)=><div className="relay-balance-log" key={String(row.id??i)}>
          <small>{row.at?timeOf(row.at):'未提供'}</small>
          <span className="relay-balance-log-model">{row.model||'未提供'}{row.responseModel?' → '+row.responseModel:''}</span>
          <span>入 {numOr(row.promptTokens)} / 出 {numOr(row.completionTokens)} / 缓存 {numOr(row.cacheTokens)}</span>
          <span className={row.category==='error'?'is-failed':''}>{LOG_CATEGORY_LABEL[row.category]||'未提供类型'}</span>
          <span>{row.category==='consume'
            ?(row.cost===null?'未提供':money(row.currency,row.cost)+'（真实扣费）')
            :row.amount===null?'未提供'
            :(row.category==='topup'||row.category==='refund'?'+':'')+money(row.currency,row.amount)}</span>
        </div>)}
        {logs&&logs.pages>1&&<div className="relay-ledger-pager">
          <button type="button" disabled={logs.page<=1} onClick={()=>void loadSiteLogs(site,logs.page-1)}>上一页</button>
          <span>{logs.page} / {logs.pages}（共 {logs.total} 条）</span>
          <button type="button" disabled={logs.page>=logs.pages} onClick={()=>void loadSiteLogs(site,logs.page+1)}>下一页</button>
        </div>}
      </div>:<div className="relay-balance-logs">
        {local.rows.length===0&&<p className="relay-balance-reason">本地暂无符合条件的调用记录。</p>}
        {local.rows.map(row=><div className="relay-balance-log" key={row.id}>
          <small>{timeOf(row.at)}</small>
          <span>{assistantName(row.assistantId)}</span>
          <span className="relay-balance-log-model">{row.model||'未提供'} · {USAGE_KIND_LABEL[row.kind||'chat']||row.kind}{row.trigger?' · '+row.trigger:''}{row.trial?' · 试测':''}</span>
          <span>入 {numOr(row.promptTokens)} / 出 {numOr(row.completionTokens)} / 缓存 {numOr(row.cacheTokens)}{row.estimatedTokens?' · 估算 '+row.estimatedTokens+' Token':''}</span>
          <span className={row.ok===false?'is-failed':''}>{row.ok===true?'成功':row.ok===false?'失败'+(row.status?' HTTP '+row.status:''):'已记录'}</span>
          <span>{row.cost!==null?money(row.currency,row.cost)+'（估算）'
            :row.balanceChange!==null&&row.balanceChange!==undefined?'账户变化 '+money(row.currency,row.balanceChange)
            :row.subscription||row.sourceType==='credits'?'订阅/额度 · 只计 Token'
            :'未提供（未设价或用量未上报）'}</span>
        </div>)}
        {local.pages>1&&<div className="relay-ledger-pager">
          <button type="button" disabled={local.page<=1} onClick={()=>setLocalPage(local.page-1)}>上一页</button>
          <span>{local.page} / {local.pages}（共 {local.total} 条）</span>
          <button type="button" disabled={local.page>=local.pages} onClick={()=>setLocalPage(local.page+1)}>下一页</button>
        </div>}
      </div>}
      <details className="relay-ledger-config">
        <summary>配置</summary>
        <div className="relay-ledger-config-body">
          <label>查询方式<SoftSelect ariaLabel="查询方式" value={config.method}
            onChange={v=>saveConfig(site.id,{method:v as LedgerMethod})}
            options={(Object.keys(METHOD_LABEL) as LedgerMethod[]).map(m=>({value:m,label:METHOD_LABEL[m]}))}/></label>
          {config.method==='panel'&&<>
            <label>面板访问令牌<MaskedInput aria-label="面板访问令牌"
              value={config.panelToken} onChange={e=>saveConfig(site.id,{panelToken:e.target.value})}
              placeholder="个人设置 → 安全设置 → 系统访问令牌"/></label>
            <label>用户 ID<input aria-label="面板用户 ID" autoCapitalize="off" spellCheck={false}
              value={config.panelUserId} onChange={e=>saveConfig(site.id,{panelUserId:e.target.value})}/></label>
          </>}
          {config.method==='manual'&&<div className="relay-ledger-pair">
            <label>手动余额<input aria-label="手动余额" type="number" step="any"
              value={config.manualBalance??''} placeholder="自己填的数"
              onChange={e=>saveConfig(site.id,{manualBalance:e.target.value===''?null:Number(e.target.value)})}/></label>
            <label>币种<input aria-label="手动币种" maxLength={4} value={config.manualCurrency}
              onChange={e=>saveConfig(site.id,{manualCurrency:e.target.value})}/></label>
          </div>}
          <div className="relay-ledger-pair">
            <label>低余额提醒（≤）<input aria-label="低余额阈值" type="number" step="any"
              value={config.lowThreshold??''} placeholder="未填不提醒"
              onChange={e=>saveConfig(site.id,{lowThreshold:e.target.value===''?null:Number(e.target.value)})}/></label>
            <label className="relay-ledger-check"><input type="checkbox" checked={config.mergeConfirmed}
              onChange={e=>saveConfig(site.id,{mergeConfirmed:e.target.checked})}/>多 Key 同一账户，合并余额</label>
          </div>
          {site.keys.length>0&&<p className="relay-balance-reason">已关联 Key：{site.keys.map(k=>k.maskedKey).join('、')}（只显示尾号）</p>}
          {site.vendors.map(v=>{const c=vendorBalanceConfig(vendors.find(x=>x.id===v.vendorId)||{})
            return <p className="relay-balance-reason" key={v.vendorId}>{v.vendorName}：接口预设 {c.preset}，除数 {c.divisor}，币种 {c.currency}（在模型管理供应商配置里改）</p>})}
          <div className="relay-ledger-actions">
            <button type="button" disabled={busyIds.has(site.id)||(!siteBalanceAllowed(site)&&config.method!=='manual')} onClick={()=>void querySite(site)}>重试查询</button>
            {site.origin&&<button type="button" onClick={()=>openInAppBrowser(site.origin,site.name)}>打开站点</button>}
          </div>
        </div>
      </details>
      {config.lastError&&<details className="relay-ledger-config">
        <summary>上次查询失败详情</summary>
        <p className="relay-balance-reason">{relayLedgerFailureText({reason:config.lastError.reason,status:config.lastError.status??undefined})}
          （{timeOf(config.lastError.at)}）{config.lastSuccess?' 上面保留的是上次成功结果（'+timeOf(config.lastSuccess.at)+'）。':''}</p>
      </details>}
    </div>
  }

  const renderSite=(site:LedgerSite,compact=false)=>{
    const config=ledgerSiteConfig(ledger,site.id)
    const result=merged[site.id]
    const busy=busyIds.has(site.id)
    // 手动余额改完立即显示（修41），标手动记录，不等刷新。
    const shown=config.method==='manual'&&config.manualBalance!==null&&config.manualBalance!==undefined
      ?{remaining:config.manualBalance,currency:config.manualCurrency,source:'manual',stale:false}
      :result&&result.remaining!==null
      ?{remaining:result.remaining,currency:result.currency||config.manualCurrency,source:result.balances[0]?.source,stale:false}
      :config.lastSuccess
        ?{remaining:config.lastSuccess.remaining,currency:config.lastSuccess.currency,source:config.lastSuccess.source,stale:!!result||!!config.lastError}
        :null
    const monitoredSite=siteBalanceAllowed(site)
    const low=monitoredSite&&siteLow(site.id,shown)
    const today=(siteCosts.get(site.id)?.currencies||[]).filter(c=>c.today.calls>0)
    const expanded=expandedId===site.id
    return <div className={'relay-balance-row-wrap'+(compact?' relay-balance-row-compact':'')+(monitoredSite?' relay-balance-row-monitored':'')} key={site.id}>
      <div className="relay-balance-row">
        <button type="button" className="relay-ledger-site-toggle" aria-expanded={expanded}
          onClick={()=>{setExpandedId(expanded?'':site.id);setTab('local');setLocalPage(1)}}>
          <span className="relay-balance-name">{site.name}
            {low&&<i className="relay-balance-low">低余额</i>}
            {site.kind==='subscription'
              ?<i className="relay-balance-source">订阅额度</i>
              :monitoredSite&&shown?.source&&<i className="relay-balance-source">{SOURCE_LABEL[shown.source]||''}</i>}
          </span>
          <QjChevron open={expanded}/>
        </button>
        {monitoredSite&&(busy&&!shown
          ?<span className="relay-balance-unknown">查询中…</span>
          :shown
            ?<span className={'relay-balance-amount'+(low?' is-low':'')+(shown.stale?' is-stale':'')}>
              <small>{shown.currency}</small>{shown.remaining.toFixed(2)}{shown.stale?'（上次）':''}</span>
            :<span className="relay-balance-unknown">{result&&result.unlimitedTokenCount>0?'Key 不限额，账户未查到':'余额未查到'}</span>)}
        {compact?<small className="relay-balance-history-count">{site.recordCount?site.recordCount.toLocaleString('zh-CN')+' 条记录':'暂无记录'}</small>:
          <span className="relay-balance-today">
            {today.length>0&&<span>今日 {todayCount(site).toLocaleString('zh-CN')} 次</span>}
            {today.filter(c=>c.today.estimateCalls>0||c.today.unknownCalls>0).map(c=><span key={c.currency}>
              {c.today.estimateCalls>0?money(c.currency,c.today.estimateCost)+' 估':''}{c.today.unknownCalls>0?(c.today.estimateCalls>0?' · ':'')+c.today.unknownCalls+' 条费用未知':''}
            </span>)}
            {monitoredSite&&<span>{busy?'查询中':config.lastError&&result?'查询失败，保留上次':config.lastSuccess?timeOf(config.lastSuccess.at)+' 更新':today.length===0?'今日无调用':METHOD_LABEL[config.method]}</span>}
          </span>}
        {monitoredSite&&<button type="button" className="relay-balance-refresh" data-icon-action aria-label={'刷新 '+site.name}
          disabled={busy} onClick={()=>void querySite(site)}><IconRefresh size={14}/></button>}
      </div>
      {expanded&&renderDetail(site)}
    </div>
  }

  const entry=dock
    ?<button type="button" className="phone-app-icon relay-balance-entry"
        aria-label={'中转账本'+(hasLow?'（有低余额）':'')} title="中转账本"
        onClick={()=>{const read=readVendors();setVendors(read.vendors);setVendorsError(read.error);setOpen(true)}}>
        <PhoneObjectIcon kind="ledger"><IconLedger size={24}/></PhoneObjectIcon>{hasLow&&<i className="relay-balance-dot" aria-hidden="true"/>}
      </button>
    :<button type="button" className="mini-public-app relay-balance-entry"
        aria-label={'中转账本'+(hasLow?'（有低余额）':'')}
        onClick={()=>{const read=readVendors();setVendors(read.vendors);setVendorsError(read.error);setOpen(true)}}>
        <span className="mini-public-app-icon" aria-hidden="true"><IconLedger size={22}/></span>
        <span className="mini-public-app-name">中转账本</span>
        {hasLow&&<i className="relay-balance-dot" aria-hidden="true"/>}
      </button>

  return <>
    {entry}
    {open&&<PaperPanel title="中转账本" onClose={()=>setOpen(false)}>
      <div className="relay-balance-panel">
        {!!monitored.length&&<div className="relay-balance-head">
          <b>关注余额</b>
          <button type="button" className="relay-balance-refresh" disabled={busyIds.size>0}
            onClick={()=>void refreshAll()}>
            <IconRefresh size={15}/>{busyIds.size?'查询中…':'刷新余额'}
          </button>
        </div>}
        {ledger.corrupt&&<p className="relay-balance-reason" role="alert">账本配置数据损坏，原文已保留备份，暂停写入以免覆盖。</p>}
        {vendorsError&&<p className="relay-balance-reason" role="alert">{vendorsError}</p>}
        {recordsState.error&&<p className="relay-balance-reason" role="alert">{recordsState.error}</p>}
        {writeError&&<p className="relay-balance-reason" role="alert">{writeError}</p>}
        {monitored.map(site=>renderSite(site))}
        {!!usedToday.length&&<section className="relay-balance-usage-group" aria-label="今日使用">
          <h3>今日使用 <small>仅统计调用</small></h3>
          {usedToday.map(site=>renderSite(site))}
        </section>}
        {!monitored.length&&!usedToday.length&&<p className="relay-balance-empty">{vendorsError||recordsState.error?'数据读取失败，详见上方提示。':'暂无关注余额或今日调用。在供应商配置开启余额监控即可关注。'}</p>}
        {!!otherSites.length&&<details className="relay-balance-history">
          <summary><span>其他供应商与历史</span><small>{otherSites.length} 家</small><QjChevron/></summary>
          {otherSites.map(site=>renderSite(site,true))}
        </details>}
      </div>
    </PaperPanel>}
  </>
}
