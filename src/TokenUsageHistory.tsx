import {useState} from 'react'
import {IconChevronRight} from './icons'
import {tokenUsageParts,type TokenUsageRecord} from './tokenUsageHistory'
import './TokenUsageHistory.css'

function dateLabel(value:string){
  if(!value)return '时间未记录'
  const date=new Date(value)
  const pad=(n:number)=>String(n).padStart(2,'0')
  return pad(date.getFullYear()%100)+'/'+pad(date.getMonth()+1)+'/'+pad(date.getDate())+' '+pad(date.getHours())+':'+pad(date.getMinutes())
}

function TokenRecord({record,assistantName}:{record:TokenUsageRecord;assistantName?:string}){
  const parts=tokenUsageParts(record.parts)
  const values=parts.filter((part):part is{label:string;value:number}=>part.value!==undefined&&part.value>0)
  const sum=values.reduce((n,part)=>n+part.value,0)
  return <details className="qj-token-record">
    <summary>
      <time dateTime={record.at||undefined}>{dateLabel(record.at)}</time>
      <span className="qj-token-record-total">用量：{record.total??'未上报'}</span>
      <span className="qj-token-record-chevron" aria-hidden="true"><IconChevronRight size={14}/></span>
    </summary>
    <div className="qj-token-record-card qj-panel">
      {sum>0&&<div className="qj-token-record-bar" aria-hidden="true">
        {values.map((part,index)=><i key={part.label} style={{flexGrow:part.value,opacity:0.9-index*0.18}} title={part.label}/>)}
      </div>}
      <dl>{parts.map(({label,value})=><div key={label}>
        <dt>{label}</dt>
        <dd title={value===undefined?'未记录':'估算 '+value}>
          {value===undefined?'未记录':value===0?'≈0':<><small>≈</small>{value>=100000?Math.round(value/100)/100+'w':value}</>}
        </dd>
      </div>)}</dl>
      <div className="qj-token-record-usage">用量：{record.total??'未上报'}</div>
      {assistantName&&<small>助手：{assistantName}</small>}
      {!record.parts?<small>这条旧记录未保存分项。</small>:<small>分项为文字估算，不等于接口总量。</small>}
    </div>
  </details>
}
export function TokenUsageList({records,assistantName}:{records:readonly TokenUsageRecord[];assistantName?:(id:string)=>string}){
  return records.length?<div className="qj-token-history-list">
    {records.map(record=><TokenRecord key={record.key} record={record} assistantName={assistantName?.(record.assistantId)}/>)}
  </div>:<p className="qj-token-history-empty">暂无 Token 用量记录</p>
}
export function TokenUsageHistory({records,assistantName}:{records:readonly TokenUsageRecord[];assistantName:(id:string)=>string}){
  const [limit,setLimit]=useState(30)
  return <section className="qj-token-history-page" aria-label="Token 使用明细">
    <TokenUsageList records={records.slice(0,limit)} assistantName={assistantName}/>
    {records.length>limit&&<button type="button" className="qj-token-history-more qj-action" onClick={()=>setLimit(n=>n+30)}>查看更多</button>}
  </section>
}
