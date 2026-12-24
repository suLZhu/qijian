import {memo,useState} from 'react'
import {QjChevron} from './icons'
import {SoftSelect} from './SoftSelect'
import {tokenUsageParts,type TokenUsageRecord} from './tokenUsageHistory'
import './TokenUsageHistory.css'
import {parseStoredJson,preserveCorruptRaw} from './corruptBackup.mjs'
import {ordinaryRestoreWriteError} from './restoreWriteGate.mjs'
import {recordUserNotice} from './safeMode.mjs'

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
let modelPricingCorrupt=false
function loadModelPricing():Record<string,ModelPrice>{
  // 价格损坏不当空覆盖（与 TokenLedger 同口径）：保留原文、禁止改价写回。
  try{
    const raw=localStorage.getItem(MODEL_PRICING_KEY)
    const parsed=parseStoredJson(raw,v=>!!v&&typeof v==='object'&&!Array.isArray(v))
    if(parsed.status==='corrupt'){modelPricingCorrupt=true;preserveCorruptRaw(localStorage,MODEL_PRICING_KEY,raw);return{}}
    modelPricingCorrupt=false
    return parsed.status==='ok'?(parsed.value as Record<string,ModelPrice>):{}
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
    // journal 禁写 + 损坏保留（rescan 82c0 P1-2）：定价只在会话内
    // 生效，不落盘拼代/不覆盖损坏原文，诊断明示未保存。
    if(modelPricingCorrupt||ordinaryRestoreWriteError(localStorage)){recordUserNotice(modelPricingCorrupt?'模型定价数据损坏，原文已保留，改价未保存':'备份恢复未结束，模型定价未保存（仅本次会话生效），请先完成恢复','存储落盘');return}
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
