import {useCallback,useEffect,useMemo,useRef,useState} from 'react'
import {
  readRelayCalls,summarizeRelayCalls,activeBalanceTargets,collapseRelayLogs,
  fetchVendorBalance,balanceFailureText,RELAY_MONITOR_CHANGED,
  type BalanceResult,type RelayBalanceTarget,
} from './relayMonitor.mjs'
import {normalizeVendors,type Vendor} from './vendors.mjs'
import {directModelFetch} from './nativeSystem.mjs'
import {IconLedger,IconRefresh,QjChevron} from './icons'
import {PaperPanel} from './WindowHome'
import './RelayBalanceWidget.css'

// 中转站余额（公共小手机 1×1 图标，清单第 5 条重做）：
// - 公共页只占一个图标格，不再常驻大卡片；图标上红点表示已有记录里
//   某家余额低于阈值（只看本地记录，进页面不发请求，避免 New API
//   /api/usage/token/ 的关键限流被白白消耗）。
// - 点开才主动查询各站余额（probe 模式：/api/status 换算、旧站回退
//   billing、小米官方接口自动识别），可手动刷新；查不到如实写原因，
//   绝不编数字，也不拿令牌额度冒充账户余额（source 标签区分）。
// - 使用日志默认折叠，展开后同模型同状态连续记录合并计数、最多 5 组，
//   失败日志不再铺满（截图里 10 条 HTTP 402 合并成一行）。
const LOW_BALANCE_THRESHOLD=5
const VENDORS_KEY='ai-home.vendors'

function readVendors():Vendor[]{
  try{
    const raw=localStorage.getItem(VENDORS_KEY)
    return raw?normalizeVendors(JSON.parse(raw)):[]
  }catch{return []}
}

const SOURCE_LABEL:Record<string,string>={account:'账户余额',token:'令牌额度',billing:'账单额度'}
const money=(currency:string,value:number)=>currency+value.toFixed(2)
const timeOf=(iso:string)=>iso?new Date(iso).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):''

export function RelayBalanceWidget(){
  const [revision,setRevision]=useState(0)
  const [open,setOpen]=useState(false)
  const [vendors,setVendors]=useState<Vendor[]>([])
  const [results,setResults]=useState<Record<string,BalanceResult>>({})
  const [busy,setBusy]=useState(false)
  const [queriedAt,setQueriedAt]=useState('')
  const [logsOpenId,setLogsOpenId]=useState('')
  const querying=useRef(false)

  useEffect(()=>{
    const onChange=()=>setRevision(v=>v+1)
    window.addEventListener(RELAY_MONITOR_CHANGED,onChange)
    window.addEventListener('storage',onChange)
    return ()=>{
      window.removeEventListener(RELAY_MONITOR_CHANGED,onChange)
      window.removeEventListener('storage',onChange)
    }
  },[])

  const records=useMemo(()=>{
    try{return readRelayCalls(localStorage)}catch{return []}
    // revision 是监控记录变更的刷新信号，故意作为依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[revision])
  const summary=useMemo(()=>summarizeRelayCalls(records),[records])
  const targets=useMemo(
    ()=>activeBalanceTargets(vendors,summary.vendors),
    [vendors,summary],
  )
  const hasLow=summary.vendors.some(v=>v.lastBalance!==null&&v.lastBalance<LOW_BALANCE_THRESHOLD)

  const refresh=useCallback(async()=>{
    if(querying.current)return
    querying.current=true
    setBusy(true)
    try{
      const fresh=readVendors()
      setVendors(fresh)
      const list=activeBalanceTargets(fresh,summary.vendors)
      const entries=await Promise.all(list.map(async(target):Promise<[string,BalanceResult]>=>{
        if(!target.queryable||!target.vendor){
          return [target.vendorId,{ok:false,remaining:null,currency:target.summary?.currency||'¥',reason:'no-key'}]
        }
        const result=await fetchVendorBalance({
          vendor:target.vendor,key:target.key,
          fetchImpl:directModelFetch as any,timeoutMs:5000,probe:true,force:true,
        })
        return [target.vendorId,result]
      }))
      setResults(Object.fromEntries(entries))
      setQueriedAt(new Date().toISOString())
    }finally{
      querying.current=false
      setBusy(false)
    }
  },[summary])

  // 点开面板才主动查一次；关掉再开重新查（余额就是要看当下的）。
  useEffect(()=>{
    if(open)void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[open])

  const renderTarget=(target:RelayBalanceTarget)=>{
    const result=results[target.vendorId]
    const s=target.summary
    const fresh=result?.ok&&result.remaining!==null?result:null
    const shownBalance=fresh?fresh.remaining:(s?.lastBalance??null)
    const shownCurrency=fresh?fresh.currency:(s?.currency||result?.currency||'¥')
    const low=shownBalance!==null&&shownBalance<LOW_BALANCE_THRESHOLD
    const logs=logsOpenId===target.vendorId
      ?collapseRelayLogs(records.filter(row=>row.vendorId===target.vendorId).slice(-50).reverse(),5)
      :null
    const logTotal=records.filter(row=>row.vendorId===target.vendorId).length
    return <div className="relay-balance-row-wrap" key={target.vendorId}>
      <div className="relay-balance-row">
        <span className="relay-balance-name">{target.vendorName}
          {low&&<i className="relay-balance-low">低</i>}
          {fresh?.source&&<i className="relay-balance-source">{SOURCE_LABEL[fresh.source]||''}</i>}
        </span>
        {busy&&!result
          ?<span className="relay-balance-unknown">查询中…</span>
          :shownBalance!==null
            ?<span className={'relay-balance-amount'+(low?' is-low':'')+(fresh?'':' is-stale')}>
              <small>{shownCurrency}</small>{shownBalance.toFixed(2)}</span>
            :<span className="relay-balance-unknown">余额未查到</span>}
        {s&&<span className="relay-balance-today">
          <span>{s.today.cost>0?'今日 '+money(s.currency,s.today.cost)
            :s.today.calls>0?'今日 '+s.today.calls+' 次':'今日无调用'}</span>
          <span>{s.todayRate===null?'成功 —':'成功 '+Math.round(s.todayRate*100)+'%'}</span>
        </span>}
      </div>
      {!fresh&&result&&!busy&&<p className="relay-balance-reason">
        {target.skipReason||balanceFailureText(result)}
        {s?.lastBalance!==null&&s?.lastBalance!==undefined
          ?' 上面是上次查到的（'+timeOf(s.lastBalanceAt)+'）。':''}
      </p>}
      {logTotal>0&&<button type="button" className="relay-balance-logs-toggle"
        aria-expanded={logsOpenId===target.vendorId}
        onClick={()=>setLogsOpenId(logsOpenId===target.vendorId?'':target.vendorId)}>
        最近日志（{logTotal} 条）<QjChevron open={logsOpenId===target.vendorId}/>
      </button>}
      {logs&&<div className="relay-balance-logs">
        {logs.groups.map(row=><div className="relay-balance-log" key={row.id}>
          <small>{row.at.slice(5,16).replace('T',' ')}</small>
          <span className="relay-balance-log-model">{row.model||'—'}{row.kind==='image'?' · 生图':''}
            {row.count>1&&<i className="relay-balance-log-count">×{row.count}</i>}</span>
          <span className={row.ok?'':'is-failed'}>{row.ok?'成功':'失败'+(row.status?' HTTP '+row.status:'')}</span>
          <span>{row.cost===null?'—':money(row.currency,row.cost)+(row.costSource==='estimate'?'（估算）':row.costSource==='balance'?'（真实）':'')}</span>
        </div>)}
        {logs.hidden>0&&<p className="relay-balance-logs-hidden">其余 {logs.hidden} 条已折叠</p>}
      </div>}
    </div>
  }

  return <>
    <button type="button" className="mini-public-app relay-balance-entry"
      aria-label={'中转站余额'+(hasLow?'（有低余额）':'')}
      onClick={()=>{setVendors(readVendors());setOpen(true)}}>
      <span className="mini-public-app-icon" aria-hidden="true"><IconLedger size={22}/></span>
      <span className="mini-public-app-name">中转余额</span>
      {hasLow&&<i className="relay-balance-dot" aria-hidden="true"/>}
    </button>
    {open&&<PaperPanel title="中转站余额" onClose={()=>setOpen(false)}>
      <div className="relay-balance-panel">
        <div className="relay-balance-head">
          <small>{busy?'正在查各站余额…':queriedAt?timeOf(queriedAt)+' 查询':'点开自动查询'}</small>
          <button type="button" className="relay-balance-refresh" disabled={busy}
            onClick={()=>void refresh()}>
            <IconRefresh size={15}/>刷新
          </button>
        </div>
        {targets.length===0
          ?<p className="relay-balance-empty">还没有可查的中转站。在「模型管理 → 供应商」里给中转站填好 Key 后，这里点开就能查每家的余额；查不到会如实说原因。</p>
          :targets.map(renderTarget)}
      </div>
    </PaperPanel>}
  </>
}
