import {memo,useState} from 'react'
import {QjChevron} from './icons'
import {SoftSelect} from './SoftSelect'
import {tokenUsageParts,type TokenUsageRecord} from './tokenUsageHistory'
import './TokenUsageHistory.css'
import {recordUserNotice} from './safeMode.mjs'
import {
  loadLedgerPricing,lookupLedgerPrice,saveLedgerPrice,isPriced,
  type LedgerPrice,type LedgerPricing,
} from './ledgerPricing.mjs'
import {vendorBalanceConfig} from './relayMonitor.mjs'

// 聊天 Token 面板与 Token 累计账、中转账本共用唯一价格源
// （ledgerPricing，并16）：按助手+渠道+模型查价/改价，面板显示
// 元/百万只是换算展示，存的是统一源的元/千。没设价写「未设价」，
// 旧记录没模型名不拿当前模型顶替算钱（修45）。
type Mode='perToken'|'perCall'
type ModelPrice={mode:Mode;input:string;output:string;cache:string;perCall:string;currency:string}
const emptyPrice=():ModelPrice=>({mode:'perToken',input:'',output:'',cache:'',perCall:'',currency:'¥'})

const toPanelPrice=(price:LedgerPrice|undefined):ModelPrice=>{
  if(!price)return emptyPrice()
  const perMillion=(raw:string|undefined)=>{
    if(raw===undefined||raw==='')return ''
    const n=Number(raw)
    return Number.isFinite(n)?String(n*1000):''
  }
  if(price.mode==='perCall')return{...emptyPrice(),mode:'perCall',perCall:price.price,currency:price.currency||'¥'}
  const hasSplit=price.inputPrice!==undefined||price.outputPrice!==undefined||price.cachePrice!==undefined
  return{mode:'perToken',
    input:perMillion(hasSplit?price.inputPrice:price.price),
    output:perMillion(hasSplit?price.outputPrice:price.price),
    cache:perMillion(price.cachePrice),
    perCall:'',currency:price.currency||'¥'}
}
const toLedgerPrice=(price:ModelPrice):LedgerPrice=>{
  const perThousand=(raw:string)=>{
    if(raw==='')return ''
    const n=Number(raw)
    return Number.isFinite(n)?String(n/1000):''
  }
  if(price.mode==='perCall')return{mode:'perCall',price:price.perCall,currency:price.currency}
  return{mode:'perToken',price:'',inputPrice:perThousand(price.input),
    outputPrice:perThousand(price.output),cachePrice:perThousand(price.cache),currency:price.currency}
}
// 供应商估算单价兜底（与中转账本同口径）：统一源没设价时按次估。
function vendorEstimatePrice(vendorId:string|undefined):ModelPrice|undefined{
  if(!vendorId)return undefined
  try{
    const vendors=JSON.parse(localStorage.getItem('ai-home.vendors')||'[]')
    const vendor=Array.isArray(vendors)?vendors.find((v:any)=>v?.id===vendorId):undefined
    if(!vendor)return undefined
    const config=vendorBalanceConfig(vendor)
    return config.estimatePerCall>0
      ?{...emptyPrice(),mode:'perCall',perCall:String(config.estimatePerCall),currency:config.currency}
      :undefined
  }catch{return undefined}
}
const num=(raw:string)=>{const n=Number(raw);return Number.isFinite(n)&&n>=0?n:null}
export function recordCostInfo(record:TokenUsageRecord,price:ModelPrice):{cost:number;estimated:boolean}|undefined{
  if(price.mode==='perCall'){
    const per=num(price.perCall)
    return per===null?undefined:{cost:record.calls*per,estimated:false}
  }
  const input=num(price.input),output=num(price.output)
  const cache=num(price.cache)??input
  if(input===null&&output===null&&cache===null)return undefined
  const prompt=record.promptTokens??record.estimatedPromptTokens
  const completion=record.completionTokens??record.estimatedCompletionTokens
  if(prompt===undefined||completion===undefined)return undefined
  // 缓存未上报且缓存价与输入价不同：算不出，不按 0 冒充（修45）。
  if(record.cachedTokens===undefined&&record.promptTokens!==undefined&&cache!==input)return undefined
  const cached=Math.min(prompt,record.cachedTokens??0)
  if(prompt-cached>0&&input===null)return undefined
  if(completion>0&&output===null)return undefined
  if(cached>0&&cache===null)return undefined
  return{cost:((prompt-cached)*(input||0)+completion*(output||0)+cached*(cache||0))/1_000_000,
    estimated:record.promptTokens===undefined||record.completionTokens===undefined}
}
export function recordCost(record:TokenUsageRecord,price:ModelPrice):number|undefined{
  return recordCostInfo(record,price)?.cost
}
const money=(currency:string,value:number)=>currency+'：'+(value===0?'0':value.toFixed(4).replace(/0+$/,'').replace(/\.$/,''))

function dateLabel(value:string){
  if(!value)return '时间未记录'
  const date=new Date(value)
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(date.getFullYear()%100)+'/'+pad(date.getMonth()+1)+'/'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes())
}

const TokenRecord=memo(function TokenRecord({record,assistantName,pricing,onPrice}:{
  record:TokenUsageRecord;assistantName?:string
  pricing:LedgerPricing;onPrice:(record:TokenUsageRecord,next:ModelPrice)=>void
}){
  const parts=tokenUsageParts(record.parts)
  const model=record.model||''
  const unified=model?lookupLedgerPrice(pricing,record.assistantId,record.channelKey||'',model,record.subscription):undefined
  const price=model?toPanelPrice(unified||undefined):emptyPrice()
  const effectivePrice=model&&!isPriced(unified)?(vendorEstimatePrice(record.channelKey)||price):price
  const costInfo=model&&!record.subscription?recordCostInfo(record,effectivePrice):undefined
  const cost=costInfo?.cost
  const priced=isPriced(unified)||effectivePrice!==price
  const estimatedTotal=record.estimatedPromptTokens
  const residual=record.promptTokens!==undefined&&estimatedTotal!==undefined
    ?record.promptTokens-estimatedTotal:undefined
  const cacheRate=record.cachedTokens!==undefined&&record.promptTokens
    ?(record.cachedTokens/record.promptTokens*100).toFixed(1):undefined
  const patch=(next:Partial<ModelPrice>)=>{if(model)onPrice(record,{...price,...next})}
  const priceField=(label:string,key:'input'|'output'|'cache'|'perCall',unit:string)=>
    <label className="qj-token-price-field">{label}<span><input className="qj-input" aria-label={label+'价格 '+model} type="number" min="0" step="0.0001" inputMode="decimal"
      value={price[key]} placeholder="未设价" disabled={!model} onChange={e=>patch({[key]:e.target.value})}/><small>{unit}</small></span></label>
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
          <div><dt>实际输入：</dt><dd>{record.promptTokens??'未上报'}</dd></div>
          <div><dt>缓存命中：</dt><dd>{record.cachedTokens===undefined?'未上报':record.cachedTokens+(cacheRate!==undefined?' ('+cacheRate+'%)':'')}</dd></div>
          <div><dt>实际输出：</dt><dd>{record.completionTokens===undefined?'未上报':record.completionTokens+(record.reasoningTokens!==undefined?'（含思考 '+record.reasoningTokens+'）':'')}</dd></div>
        </dl>
        <div className="qj-token-record-usage">用量：{record.total??'未上报'}</div>
        {assistantName&&<small>助手：{assistantName}</small>}
        {!record.parts?<small>这条旧记录未保存分项。</small>
          :<small>分项为文字估算{estimatedTotal!==undefined?'，估算合计 '+estimatedTotal:''}
            {residual!==undefined?'；与实际输入差额 '+(residual>=0?'+':'')+residual+'（估算误差/图片与协议开销等未归类）':''}。</small>}
      </div>
      <div className="qj-token-card-right">
        <div className="qj-token-model"><span>使用模型</span><b title={model||undefined}>{model||'未记录模型'}</b></div>
        {record.subscription
          ?<div className="qj-token-cost">订阅 · 只计 Token，不计价</div>
          :!model
          ?<div className="qj-token-cost">没记录模型名，不算钱</div>
          :<>
        <label className="qj-token-fee-mode"><span>费用：</span>
          <SoftSelect ariaLabel={'费用计费方式 '+model} value={price.mode}
            onChange={value=>patch({mode:value as Mode})}
            options={[{value:'perToken',label:'按量'},{value:'perCall',label:'按次'}]}/>
        </label>
        {price.mode==='perCall'
          ?priceField('按次','perCall',price.currency+'/次')
          :<>{priceField('输入','input',price.currency+'/百万')}{priceField('输出','output',price.currency+'/百万')}{priceField('缓存','cache',price.currency+'/百万')}</>}
        <div className="qj-token-cost">{!priced?'未设价'
          :cost===undefined?'算不出（用量未上报或分项未设全）'
          :money(effectivePrice.currency,cost)+(costInfo?.estimated?'（估算）':'')}</div>
        {price.mode==='perToken'&&record.cachedTokens===undefined&&record.promptTokens!==undefined&&<small>缓存未上报{num(price.cache)!==null&&num(price.cache)!==num(price.input)?'，缓存价与输入价不同时不算钱':'，按输入价估'}。</small>}
        </>}
      </div>
    </div>
  </details>
})
export function TokenUsageList({records,assistantName}:{records:readonly TokenUsageRecord[];assistantName?:(id:string)=>string}){
  const [pricingState,setPricingState]=useState(()=>loadLedgerPricing(localStorage))
  const [priceError,setPriceError]=useState('')
  const onPrice=(record:TokenUsageRecord,next:ModelPrice)=>{
    if(!record.model)return
    if(pricingState.corrupt){
      setPriceError('价格数据损坏，原文已保留，改价未保存。')
      recordUserNotice('模型定价数据损坏，原文已保留，改价未保存','存储落盘')
      return
    }
    try{
      const saved=saveLedgerPrice(localStorage,pricingState.pricing,record.assistantId,
        record.channelKey||'',record.model,record.subscription===true,toLedgerPrice(next))
      setPricingState({pricing:saved,corrupt:false})
      setPriceError('')
    }catch(error){
      setPriceError('价格未能保存，本次修改没有落盘。')
      recordUserNotice('模型定价未能保存：'+(error instanceof Error?error.message:String(error)),'存储落盘')
    }
  }
  const [limit,setLimit]=useState(30)
  return records.length?<div className="qj-token-history-list">
    {priceError&&<p role="alert">{priceError}</p>}
    {records.slice(0,limit).map(record=><TokenRecord key={record.key} record={record} assistantName={assistantName?.(record.assistantId)}
      pricing={pricingState.pricing} onPrice={onPrice}/>)}
    {records.length>limit&&<button type="button" className="qj-token-history-more qj-action" onClick={()=>setLimit(n=>n+30)}>查看更多（还有 {records.length-limit} 条）</button>}
  </div>:<p className="qj-token-history-empty">暂无 Token 用量记录</p>
}
