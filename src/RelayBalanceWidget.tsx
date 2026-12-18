import {useEffect,useMemo,useState} from 'react'
import {readRelayCalls,summarizeRelayCalls,RELAY_MONITOR_CHANGED} from './relayMonitor.mjs'
import './RelayBalanceWidget.css'

// 中转站余额组件（公共小手机，一行一家）：名字左、余额大、今日花费与
// 成功率小字靠右；余额低于 5 变红加「低」标，查不到就写「余额未查到」
// 不编数字。点一行展开该家最近十条使用日志。数据来自中转监控记录
// （供应商页的余额监控配置不变，调用前后差额记账）。
// 低余额阈值（按各家余额币种单位计，默认 5）：低于此值标红加「低」。
// 简单命名常量，要调改这里一处；暂不做设置项。
const LOW_BALANCE_THRESHOLD=5

export function RelayBalanceWidget(){
  const [revision,setRevision]=useState(0)
  const [openId,setOpenId]=useState('')
  useEffect(()=>{
    const onChange=()=>setRevision(v=>v+1)
    window.addEventListener(RELAY_MONITOR_CHANGED,onChange)
    window.addEventListener('storage',onChange)
    return ()=>{
      window.removeEventListener(RELAY_MONITOR_CHANGED,onChange)
      window.removeEventListener('storage',onChange)
    }
  },[])
  const summary=useMemo(()=>{
    try{return summarizeRelayCalls(readRelayCalls(localStorage))}catch{return summarizeRelayCalls([])}
  },[revision])
  const updatedAt=summary.vendors.reduce((latest,v)=>{
    const at=Date.parse(v.lastBalanceAt||v.lastAt||'')||0
    return Math.max(latest,at)
  },0)
  const money=(currency:string,value:number)=>currency+value.toFixed(2)
  return <section className="relay-balance ui-broken-box ui-broken-box--card" aria-label="中转站余额">
    <header className="relay-balance-head">
      <b>中转站余额</b>
      {updatedAt>0&&<small>{new Date(updatedAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})} 更新</small>}
    </header>
    {summary.vendors.length===0
      ?<p className="relay-balance-empty">还没有中转记录。用中转站调用后，这里会显示每家的余额；余额接口在「模型管理 → 供应商 → 某家 → 余额监控」里配。</p>
      :summary.vendors.map(v=>{
        const low=v.lastBalance!==null&&v.lastBalance<LOW_BALANCE_THRESHOLD
        const open=openId===v.vendorId
        const logs=open?summary.recent.filter(row=>row.vendorId===v.vendorId).slice(0,10):[]
        return <div className="relay-balance-row-wrap" key={v.vendorId}>
          <button type="button" className="relay-balance-row" aria-expanded={open}
            aria-label={v.vendorName+' 使用日志'} onClick={()=>setOpenId(open?'':v.vendorId)}>
            <span className="relay-balance-name">{v.vendorName}
              {low&&<i className="relay-balance-low">低</i>}</span>
            {v.lastBalance!==null
              ?<span className={'relay-balance-amount'+(low?' is-low':'')}><small>{v.currency}</small>{v.lastBalance.toFixed(2)}</span>
              :<span className="relay-balance-unknown">余额未查到</span>}
            <span className="relay-balance-today">
              <span>{v.today.cost>0?'今日 '+money(v.currency,v.today.cost)
                :v.today.calls>0?'今日 '+v.today.calls+' 次':'今日无调用'}</span>
              <span>{v.todayRate===null?'成功 —':'成功 '+Math.round(v.todayRate*100)+'%'}</span>
            </span>
          </button>
          {open&&<div className="relay-balance-logs">
            {logs.length===0?<p className="relay-balance-empty">这家还没有使用日志。</p>
              :logs.map(row=><div className="relay-balance-log" key={row.id}>
                <small>{row.at.slice(5,16).replace('T',' ')}</small>
                <span className="relay-balance-log-model">{row.model||'—'}{row.kind==='image'?' · 生图':''}</span>
                <span className={row.ok?'':'is-failed'}>{row.ok?'成功':'失败'+(row.status?' HTTP '+row.status:'')}</span>
                <span>{row.cost===null?'—':money(row.currency,row.cost)+(row.costSource==='estimate'?'（估算）':row.costSource==='balance'?'（真实）':'')}</span>
              </div>)}
          </div>}
        </div>
      })}
  </section>
}
