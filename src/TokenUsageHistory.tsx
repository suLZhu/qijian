import {memo,useMemo,useState} from 'react'
import {QjChevron} from './icons'
import {SoftSelect} from './SoftSelect'
import {tokenUsageParts,type TokenUsageRecord} from './tokenUsageHistory'
import './TokenUsageHistory.css'

// 模型价格按模型名存本机：同一模型设置过一次，后面默认带入。
// 按量价为元/百万 Token，按次价为元/次。
const MODEL_PRICING_KEY='ai-home.modelPricing'
type Mode='perToken'|'perCall'
type ModelPrice={mode:Mode;input:string;output:string;cache:string;perCall:string}
const emptyPrice=():ModelPrice=>({mode:'perToken',input:'',output:'',cache:'',perCall:''})

const seedPriceCache=new Map<string,ModelPrice|undefined>()
function seedFromUsagePricing(model:string):ModelPrice|undefined{
  // 225：价格解析一次缓存，旧实现每记录每 render parse 整包 localStorage。
  if(seedPriceCache.has(model))return seedPriceCache.get(model)
  const result=seedFromUsagePricingUncached(model)
  seedPriceCache.set(model,result)
  return result
}
function seedFromUsagePricingUncached(model:string):ModelPrice|undefined{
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
// 旧价格数据可能缺 cache 等字段，读取时补默认值，不丢已填价格。
const withDefaults=(price:Partial<ModelPrice>|undefined):ModelPrice=>({...emptyPrice(),...(price||{})})
export function recordCostInfo(record:TokenUsageRecord,price:ModelPrice):{cost:number;estimated:boolean}|undefined{
  if(price.mode==='perCall')return{cost:record.calls*num(price.perCall),estimated:false}
  // 真实 usage 优先：(实际输入-缓存命中)×输入单价+缓存命中×缓存单价+实际输出×输出单价。
  // 接口未返回输入/输出时回退文字估算，并标注估算；缓存未返回按 0 算。
  const prompt=record.promptTokens??record.estimatedPromptTokens
  const completion=record.completionTokens??record.estimatedCompletionTokens
  if(prompt===undefined||completion===undefined)return undefined
  const cached=Math.min(prompt,record.cachedTokens??0)
  return{cost:((prompt-cached)*num(price.input)+completion*num(price.output)+cached*num(price.cache))/1_000_000,
    estimated:record.promptTokens===undefined||record.completionTokens===undefined}
}
export function recordCost(record:TokenUsageRecord,price:ModelPrice):number|undefined{
  return recordCostInfo(record,price)?.cost
}
const yuan=(value:number)=>'¥：'+(value===0?'0':value.toFixed(4).replace(/0+$/,'').replace(/\.$/,''))+'元'

function dateLabel(value:string){
  if(!value)return '时间未记录'
  const date=new Date(value)
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(date.getFullYear()%100)+'/'+pad(date.getMonth()+1)+'/'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes())
}

const TokenRecord=memo(function TokenRecord({record,assistantName,currentModel,pricing,onPrice}:{
  record:TokenUsageRecord;assistantName?:string;currentModel?:string
  pricing:Record<string,ModelPrice>;onPrice:(model:string,next:ModelPrice)=>void
}){
  const parts=tokenUsageParts(record.parts)
  const model=record.model||currentModel||''
  const price=model?withDefaults(pricing[model]||seedFromUsagePricing(model)):emptyPrice()
  const costInfo=model?recordCostInfo(record,price):undefined
  const cost=costInfo?.cost
  const estimatedTotal=record.estimatedPromptTokens
  const residual=record.promptTokens!==undefined&&estimatedTotal!==undefined
    ?record.promptTokens-estimatedTotal:undefined
  const cacheRate=record.cachedTokens!==undefined&&record.promptTokens
    ?(record.cachedTokens/record.promptTokens*100).toFixed(1):undefined
  const patch=(next:Partial<ModelPrice>)=>{if(model)onPrice(model,{...price,...next})}
  const priceField=(label:string,key:'input'|'output'|'cache'|'perCall',unit:string)=>
    <label className="qj-token-price-field">{label}<span><input className="qj-input" aria-label={label+'价格 '+model} type="number" min="0" step="0.0001" inputMode="decimal"
      value={price[key]} placeholder="0" disabled={!model} onChange={e=>patch({[key]:e.target.value})}/><small>{unit}</small></span></label>
  return <details className="qj-token-record">
    <summary>
      <time dateTime={record.at||undefined}>{dateLabel(record.at)}</time>
      <span className="qj-token-record-total">用量：{record.total??'未上报'}</span>
      <QjChevron className="qj-token-record-chevron"/>
    </summary>
    <div className="qj-token-record-card qj-panel">
      <div className="qj-token-card-left">
        <dl>{parts.map(({label,value})=><div key={label}>
          <dt>{label}：</dt>
          <dd title={value===undefined?'未记录':'估算 '+value}>{value===undefined?'未记录':value}</dd>
        </div>)}</dl>
        <dl className="qj-token-record-real">
          <div><dt>实际输入：</dt><dd>{record.promptTokens??'--'}</dd></div>
          <div><dt>缓存命中：</dt><dd>{record.cachedTokens===undefined?'--':record.cachedTokens+(cacheRate!==undefined?' ('+cacheRate+'%)':'')}</dd></div>
          <div><dt>实际输出：</dt><dd>{record.completionTokens===undefined?'--':record.completionTokens+(record.reasoningTokens!==undefined?'（含思考 '+record.reasoningTokens+'）':'')}</dd></div>
        </dl>
        <div className="qj-token-record-usage">用量：{record.total??'未上报'}</div>
        {assistantName&&<small>助手：{assistantName}</small>}
        {!record.parts?<small>这条旧记录未保存分项。</small>
          :<small>分项为文字估算{estimatedTotal!==undefined?'，估算合计 '+estimatedTotal:''}
            {residual!==undefined?'；与实际输入差额 '+(residual>=0?'+':'')+residual+'（估算误差/图片与协议开销等未归类）':''}。</small>}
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
          :<>{priceField('输入','input','元/百万')}{priceField('输出','output','元/百万')}{priceField('缓存','cache','元/百万')}</>}
        <div className="qj-token-cost">{cost===undefined?'¥：—（接口未上报且无估算分项）':yuan(cost)+(costInfo?.estimated?'（估算）':'')}</div>
        {price.mode==='perToken'&&record.cachedTokens===undefined&&record.promptTokens!==undefined&&<small>缓存未上报，按 0 算。</small>}
      </div>
    </div>
  </details>
})
export function TokenUsageList({records,assistantName,currentModel,pricing:sharedPricing,onPrice:sharedOnPrice}:{records:readonly TokenUsageRecord[];assistantName?:(id:string)=>string;currentModel?:string;pricing?:Record<string,ModelPrice>;onPrice?:(model:string,next:ModelPrice)=>void}){
  const [ownPricing,setPricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const pricing=sharedPricing||ownPricing
  const onPrice=sharedOnPrice||((model:string,next:ModelPrice)=>{
    const all={...pricing,[model]:next}
    setPricing(all)
    try{localStorage.setItem(MODEL_PRICING_KEY,JSON.stringify(all))}catch{/* storage unavailable */}
  })
  const [limit,setLimit]=useState(30)
  return records.length?<div className="qj-token-history-list">
    {records.slice(0,limit).map(record=><TokenRecord key={record.key} record={record} assistantName={assistantName?.(record.assistantId)}
      currentModel={currentModel} pricing={pricing} onPrice={onPrice}/>)}
    {records.length>limit&&<button type="button" className="qj-token-history-more qj-action" onClick={()=>setLimit(n=>n+30)}>查看更多（还有 {records.length-limit} 条）</button>}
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
function priceFor(model:string,pricing:Record<string,ModelPrice>){return withDefaults(pricing[model]||seedFromUsagePricing(model))}
function aggregate(records:readonly TokenUsageRecord[],pricing:Record<string,ModelPrice>){
  let total=0,cost=0,costKnown=0,costEstimated=0,prompt=0,cached=0,cachedKnown=false
  const priceCache=new Map<string,ModelPrice>()
  for(const r of records){
    total+=r.total??0;prompt+=r.promptTokens??0;cached+=r.cachedTokens??0
    if(r.cachedTokens!==undefined)cachedKnown=true
    let price=r.model?priceCache.get(r.model):undefined
    if(r.model&&!price){price=priceFor(r.model,pricing);priceCache.set(r.model,price)}
    const c=r.model&&price?recordCostInfo(r,price):undefined
    if(c!==undefined){cost+=c.cost;costKnown++;if(c.estimated)costEstimated++}
  }
  return{total,cost,costKnown,costEstimated,prompt,cached,count:records.length,
    hit:prompt&&cachedKnown?cached/prompt*100:undefined}
}
export function TokenUsageTotalCard({records,onOpen}:{records:readonly TokenUsageRecord[];onOpen:()=>void}){
  const [pricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const a=useMemo(()=>aggregate(records.filter(r=>r.time>=periodStart('month')),pricing),[records,pricing])
  return <button type="button" className="qj-token-total-card" onClick={onOpen} aria-label="Token 用量总计，查看汇总表">
    <span><b>Token 用量总计</b><small>本月 {fmt(a.total)} · 缓存命中 {a.hit===undefined?'—':a.hit.toFixed(1)+'%'} · {a.count} 次</small></span>
    <strong>{yuan(a.cost)}</strong>
  </button>
}
// 225：模型行展开才挂载记录列表，折叠时全部记录不进 DOM（旧实现
// details 里常驻上万条，点进 Token 页直接冻十几秒）。
function TokenModelRow({model,list,a,input,output,cache,assistantName,pricing,onPrice}:{
  model:string;list:TokenUsageRecord[];a:ReturnType<typeof aggregate>;input:number;output:number;cache:number
  assistantName:(id:string)=>string;pricing:Record<string,ModelPrice>;onPrice:(model:string,next:ModelPrice)=>void
}){
  const [open,setOpen]=useState(false)
  return <details className="qj-token-model-row" open={open}>
    <summary onClick={e=>{e.preventDefault();setOpen(v=>!v)}}><span><b>{model}</b><small>{a.count} 次 · 入 {compactNum(input)} · 出 {compactNum(output)} · 缓存 {compactNum(cache)}</small></span>
      <strong>{yuan(a.cost).replace('¥：','¥ ')}</strong><QjChevron/></summary>
    {open&&<TokenUsageList records={list} assistantName={assistantName} pricing={pricing} onPrice={onPrice}/>}
  </details>
}
export function TokenUsageSummary({records,assistantName}:{records:readonly TokenUsageRecord[];assistantName:(id:string)=>string}){
  const [period,setPeriod]=useState<Period>('month')
  const [pricing,setPricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const onPrice=(model:string,next:ModelPrice)=>{
    const all={...pricing,[model]:next};setPricing(all)
    try{localStorage.setItem(MODEL_PRICING_KEY,JSON.stringify(all))}catch{/* storage unavailable */}
  }
  const rows=useMemo(()=>records.filter(r=>period==='all'||r.time>=periodStart(period)),[records,period])
  const all=useMemo(()=>aggregate(rows,pricing),[rows,pricing])
  const models=useMemo(()=>{
    const byModel=new Map<string,TokenUsageRecord[]>()
    for(const r of rows){
      const model=r.model||'未记录模型'
      const list=byModel.get(model)
      if(list)list.push(r);else byModel.set(model,[r])
    }
    return [...byModel.entries()].map(([model,list])=>({model,list,a:aggregate(list,pricing),
      input:list.reduce((s,r)=>s+(r.promptTokens??0),0),output:list.reduce((s,r)=>s+(r.completionTokens??0),0),
      cache:list.reduce((s,r)=>s+(r.cachedTokens??0),0)})).sort((x,y)=>y.a.total-x.a.total)
  },[rows,pricing])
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
    {models.length?models.map(({model,list,a,input,output,cache})=><TokenModelRow key={model} model={model} list={list} a={a}
      input={input} output={output} cache={cache} assistantName={assistantName} pricing={pricing} onPrice={onPrice}/>)
      :<p className="qj-token-history-empty">暂无 Token 用量记录</p>}
    <p className="qj-token-summary-note">点模型行展开明细；价格按模型保存，与用量面板共用，费用按（实际输入-缓存命中）×输入单价+缓存命中×缓存单价+实际输出×输出单价。{all.costEstimated?'其中 '+all.costEstimated+' 条接口未上报，费用为估算。':''}{all.costKnown<all.count?'部分记录未设价格或接口未上报且无估算，未计入费用。':''}</p>
  </section>
}
