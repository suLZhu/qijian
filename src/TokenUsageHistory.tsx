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
          :<>{priceField('输入','input','元/百万')}{priceField('输出','output','元/百万')}{priceField('缓存','cache','元/百万')}</>}
        <div className="qj-token-cost">{cost===undefined?'¥：—（接口未上报输入/输出）':yuan(cost)}</div>
        {price.mode==='perToken'&&record.cachedTokens===undefined&&record.promptTokens!==undefined&&<small>缓存未上报，按 0 算。</small>}
      </div>
    </div>
  </details>
}
export function TokenUsageList({records,assistantName,currentModel}:{records:readonly TokenUsageRecord[];assistantName?:(id:string)=>string;currentModel?:string}){
  const [pricing,setPricing]=useState<Record<string,ModelPrice>>(loadModelPricing)
  const onPrice=(model:string,next:ModelPrice)=>{
    const all={...pricing,[model]:next}
    setPricing(all)
    try{localStorage.setItem(MODEL_PRICING_KEY,JSON.stringify(all))}catch{/* storage unavailable */}
  }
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
