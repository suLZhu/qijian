import {useState} from 'react'
import {IconChevronRight} from './icons'
import {SoftSelect} from './SoftSelect'
import {tokenUsageParts,type TokenUsageRecord} from './tokenUsageHistory'
import './TokenUsageHistory.css'

// 模型价格按模型名存本机：同一模型设置过一次，后面默认带入。
// 按量价为元/百万 Token，按次价为元/次。
const MODEL_PRICING_KEY='ai-home.modelPricing'
type Mode='perToken'|'perCall'
type ModelPrice={mode:Mode;input:string;output:string;cache:string;perCall:string}
const emptyPrice=():ModelPrice=>({mode:'perToken',input:'',output:'',cache:'',perCall:''})

function seedFromUsagePricing(model:string):ModelPrice|undefined{
  try{
    const all=JSON.parse(localStorage.getItem('ai-home.usagePricing')||'{}')
    for(const map of Object.values<any>(all)){
      if(!map||typeof map!=='object')continue
      for(const [key,value] of Object.entries<any>(map)){
        let name=''
        try{name=JSON.parse(key)[1]||''}catch{/* legacy key */}
        if(name!==model||!value)continue
        const perMillion=(raw:unknown)=>{const n=Number(raw);return Number.isFinite(n)&&n>0?String(n*1000):''}
        if(value.mode==='perCall')return{...emptyPrice(),mode:'perCall',perCall:String(value.price??'')}
        return{mode:'perToken',input:perMillion(value.inputPrice??value.price),output:perMillion(value.outputPrice??value.price),cache:perMillion(value.cachePrice??value.price),perCall:''}
      }
    }
  }catch{/* storage unavailable */}
  return undefined
}
function loadModelPricing():Record<string,ModelPrice>{
  try{
    const value=JSON.parse(localStorage.getItem(MODEL_PRICING_KEY)||'{}')
    return value&&typeof value==='object'?value:{}
  }catch{return{}}
}
const num=(raw:string)=>{const n=Number(raw);return Number.isFinite(n)&&n>0?n:0}
export function recordCost(record:TokenUsageRecord,price:ModelPrice):number|undefined{
  if(price.mode==='perCall')return record.calls*num(price.perCall)
  if(record.promptTokens===undefined||record.completionTokens===undefined)return undefined
  const cached=Math.min(record.promptTokens,record.cachedTokens??0)
  return ((record.promptTokens-cached)*num(price.input)+record.completionTokens*num(price.output)+cached*num(price.cache))/1_000_000
}
const yuan=(value:number)=>'¥：'+(value===0?'0':value.toFixed(4).replace(/0+$/,'').replace(/\.$/,''))+'元'

function dateLabel(value:string){
  if(!value)return '时间未记录'
  const date=new Date(value)
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(date.getFullYear()%100)+'/'+pad(date.getMonth()+1)+'/'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes())
}

function TokenRecord({record,assistantName,currentModel,pricing,onPrice}:{
  record:TokenUsageRecord;assistantName?:string;currentModel?:string
  pricing:Record<string,ModelPrice>;onPrice:(model:string,next:ModelPrice)=>void
}){
  const parts=tokenUsageParts(record.parts)
  const model=record.model||currentModel||''
  const price=model?(pricing[model]||seedFromUsagePricing(model)||emptyPrice()):emptyPrice()
  const cost=model?recordCost(record,price):undefined
  const patch=(next:Partial<ModelPrice>)=>{if(model)onPrice(model,{...price,...next})}
  const priceField=(label:string,key:'input'|'output'|'cache'|'perCall',unit:string)=>
    <label className="qj-token-price-field">{label}<span><input aria-label={label+'价格 '+model} type="number" min="0" step="0.0001" inputMode="decimal"
      value={price[key]} placeholder="0" disabled={!model} onChange={e=>patch({[key]:e.target.value})}/><small>{unit}</small></span></label>
  return <details className="qj-token-record">
    <summary>
      <time dateTime={record.at||undefined}>{dateLabel(record.at)}</time>
      <span className="qj-token-record-total">用量：{record.total??'未上报'}</span>
      <span className="qj-token-record-chevron" aria-hidden="true"><IconChevronRight size={14}/></span>
    </summary>
    <div className="qj-token-record-card qj-panel">
      <div className="qj-token-card-left">
        <dl>{parts.map(({label,value})=><div key={label}>
          <dt>{label}：</dt>
          <dd title={value===undefined?'未记录':'估算 '+value}>{value===undefined?'未记录':value}</dd>
        </div>)}</dl>
        <div className="qj-token-record-usage">用量：{record.total??'未上报'}</div>
        {assistantName&&<small>助手：{assistantName}</small>}
        {!record.parts?<small>这条旧记录未保存分项。</small>:<small>分项为文字估算，不等于接口总量。</small>}
      </div>
      <div className="qj-token-card-right">
        <div className="qj-token-model"><span>使用模型</span><b title={model||undefined}>{model||'未记录模型'}</b></div>
        <label className="qj-token-fee-mode"><span>费用：</span>
          <SoftSelect ariaLabel={'费用计费方式 '+model} value={price.mode} disabled={!model}
            onChange={value=>patch({mode:value as Mode})}
            options={[{value:'perToken',label:'按量'},{value:'perCall',label:'按次'}]}/>
        </label>
        {price.mode==='perCall'
          ?priceField('按次','perCall','元/次')
          :<>{priceField('输入','input','元/百万')}{priceField('输出','output','')}{priceField('缓存','cache','')}</>}
        <div className="qj-token-cost">{cost===undefined?'¥：—（接口未上报输入/输出）':yuan(cost)}</div>
        {price.mode==='perToken'&&record.cachedTokens===undefined&&record.promptTokens!==undefined&&<small>缓存未上报，按 0 算。</small>}
      </div>
    </div>
  </details>
}
export function TokenUsageList({records,assistantName,currentModel,pricing:sharedPricing,onPrice:sharedOnPrice}:{records:readonly TokenUsageRecord[];assistantName?:(id:string)=>string;currentModel?:string;pricing?:Record<string,ModelPrice>;onPrice?:(model:string,next:ModelPrice)=>void}){
  const [ownPricing,setPricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const pricing=sharedPricing||ownPricing
  const onPrice=sharedOnPrice||((model:string,next:ModelPrice)=>{
    const all={...pricing,[model]:next}
    setPricing(all)
    try{localStorage.setItem(MODEL_PRICING_KEY,JSON.stringify(all))}catch{/* storage unavailable */}
  })
  return records.length?<div className="qj-token-history-list">
    {records.map(record=><TokenRecord key={record.key} record={record} assistantName={assistantName?.(record.assistantId)}
      currentModel={currentModel} pricing={pricing} onPrice={onPrice}/>)}
  </div>:<p className="qj-token-history-empty">暂无 Token 用量记录</p>
}
export function TokenUsageHistory({records,assistantName}:{records:readonly TokenUsageRecord[];assistantName:(id:string)=>string}){
  const [limit,setLimit]=useState(30)
  return <section className="qj-token-history-page" aria-label="Token 使用明细">
    <TokenUsageList records={records.slice(0,limit)} assistantName={assistantName}/>
    {records.length>limit&&<button type="button" className="qj-token-history-more qj-action" onClick={()=>setLimit(n=>n+30)}>查看更多</button>}
  </section>
}

type Period='today'|'week'|'month'|'all'
const PERIODS:{value:Period;label:string}[]=[{value:'today',label:'今日'},{value:'week',label:'本周'},{value:'month',label:'本月'},{value:'all',label:'全部'}]
function periodStart(period:Period,now=new Date()){
  const start=new Date(now.getFullYear(),now.getMonth(),now.getDate())
  if(period==='today')return start.getTime()
  if(period==='week'){start.setDate(start.getDate()-((start.getDay()+6)%7));return start.getTime()}
  if(period==='month')return new Date(now.getFullYear(),now.getMonth(),1).getTime()
  return -Infinity
}
const fmt=(n:number)=>Math.round(n).toLocaleString('zh-CN')
const compactNum=(n:number)=>n>=10000?(n/1000).toFixed(n>=100000?0:1).replace(/\.0$/,'')+'k':fmt(n)
function priceFor(model:string,pricing:Record<string,ModelPrice>){return pricing[model]||seedFromUsagePricing(model)||emptyPrice()}
function aggregate(records:readonly TokenUsageRecord[],pricing:Record<string,ModelPrice>){
  let total=0,cost=0,costKnown=0,prompt=0,cached=0
  for(const r of records){
    total+=r.total??0;prompt+=r.promptTokens??0;cached+=r.cachedTokens??0
    const c=r.model?recordCost(r,priceFor(r.model,pricing)):undefined
    if(c!==undefined){cost+=c;costKnown++}
  }
  return{total,cost,costKnown,prompt,cached,count:records.length,hit:prompt?cached/prompt*100:undefined}
}
export function TokenUsageTotalCard({records,onOpen}:{records:readonly TokenUsageRecord[];onOpen:()=>void}){
  const [pricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const month=records.filter(r=>r.time>=periodStart('month'))
  const a=aggregate(month,pricing)
  return <button type="button" className="qj-token-total-card" onClick={onOpen} aria-label="Token 用量总计，查看汇总表">
    <span><b>Token 用量总计</b><small>本月 {fmt(a.total)} · 缓存命中 {a.hit===undefined?'—':a.hit.toFixed(1)+'%'} · {a.count} 次</small></span>
    <strong>{yuan(a.cost)}</strong>
  </button>
}
export function TokenUsageSummary({records,assistantName}:{records:readonly TokenUsageRecord[];assistantName:(id:string)=>string}){
  const [period,setPeriod]=useState<Period>('month')
  const [pricing,setPricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const onPrice=(model:string,next:ModelPrice)=>{
    const all={...pricing,[model]:next};setPricing(all)
    try{localStorage.setItem(MODEL_PRICING_KEY,JSON.stringify(all))}catch{/* storage unavailable */}
  }
  const rows=records.filter(r=>period==='all'||r.time>=periodStart(period))
  const all=aggregate(rows,pricing)
  const byModel=new Map<string,TokenUsageRecord[]>()
  const byAssistant=new Map<string,TokenUsageRecord[]>()
  for(const r of rows){
    const model=r.model||'未记录模型'
    byModel.set(model,[...(byModel.get(model)||[]),r])
    byAssistant.set(r.assistantId,[...(byAssistant.get(r.assistantId)||[]),r])
  }
  const models=[...byModel.entries()].map(([model,list])=>({model,list,a:aggregate(list,pricing),
    input:list.reduce((s,r)=>s+(r.promptTokens??0),0),output:list.reduce((s,r)=>s+(r.completionTokens??0),0),
    cache:list.reduce((s,r)=>s+(r.cachedTokens??0),0)})).sort((x,y)=>y.a.total-x.a.total)
  const assistants=[...byAssistant.entries()].map(([id,list])=>({id,a:aggregate(list,pricing)})).sort((x,y)=>y.a.total-x.a.total)
  const maxAssistant=Math.max(1,...assistants.map(x=>x.a.total))
  return <section className="qj-token-summary" aria-label="Token 汇总">
    <div className="qj-token-periods" role="tablist" aria-label="统计周期">
      {PERIODS.map(p=><button key={p.value} type="button" role="tab" aria-selected={period===p.value}
        onClick={()=>setPeriod(p.value)}>{p.label}</button>)}
    </div>
    <div className="qj-token-overview">
      <div><small>总用量</small><b>{fmt(all.total)}</b></div>
      <div><small>总费用</small><b>{yuan(all.cost).replace('¥：','¥ ')}</b></div>
      <div><small>请求次数</small><b>{all.count} 次</b></div>
      <div><small>缓存命中</small><b>{all.hit===undefined?'—':all.hit.toFixed(1)+'%'}</b></div>
    </div>
    <h3>按模型</h3>
    {models.length?models.map(({model,list,a,input,output,cache})=><details key={model} className="qj-token-model-row">
      <summary><span><b>{model}</b><small>{a.count} 次 · 入 {compactNum(input)} · 出 {compactNum(output)} · 缓存 {compactNum(cache)}</small></span>
        <strong>{yuan(a.cost).replace('¥：','¥ ')}</strong><IconChevronRight size={14}/></summary>
      <TokenUsageList records={list} assistantName={assistantName} pricing={pricing} onPrice={onPrice}/>
    </details>):<p className="qj-token-history-empty">暂无 Token 用量记录</p>}
    <h3>按助手</h3>
    {assistants.map(({id,a})=><div key={id} className="qj-token-assistant-row">
      <span><b>{assistantName(id)}</b><small>{yuan(a.cost).replace('¥：','¥ ')} · {compactNum(a.total)}</small></span>
      <i><em style={{width:(a.total/maxAssistant*100)+'%'}}/></i>
    </div>)}
    <p className="qj-token-summary-note">点模型行展开明细；价格按模型保存，与用量面板共用。{all.costKnown<all.count?'部分记录未设价格或接口未上报，未计入费用。':''}</p>
  </section>
}
