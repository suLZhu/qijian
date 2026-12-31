import {SoftSelect} from './SoftSelect'
import './TimeSelect.css'

const pad=(n:number)=>String(n).padStart(2,'0')
const months=Array.from({length:12},(_,n)=>({value:pad(n+1),label:String(n+1)}))

// 年月日三个下拉，不用系统日期框（原生白框不跟主题）。
// value 为 ''（不限）或 YYYY-MM-DD；选了年月日才算定下，
// 「不限」清回空。日按当月天数钳制，2 月选 31 日自动落月末。
export function DateSelect({label,value,onChange}:{label:string;value:string;onChange:(value:string)=>void}){
  const match=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value||'')
  const now=new Date()
  const year=match?Number(match[1]):now.getFullYear()
  const month=match?Number(match[2]):now.getMonth()+1
  const day=match?Number(match[3]):now.getDate()
  const years=[...new Set([year,...Array.from({length:7},(_,n)=>now.getFullYear()-5+n)])]
    .sort((a,b)=>a-b).map(y=>({value:String(y),label:String(y)}))
  const dayCount=new Date(year,month,0).getDate()
  const days=Array.from({length:dayCount},(_,n)=>({value:pad(n+1),label:String(n+1)}))
  const emit=(y:number,m:number,d:number)=>{
    const clamped=Math.min(d,new Date(y,m,0).getDate())
    onChange(y+'-'+pad(m)+'-'+pad(clamped))
  }
  return <div className="qj-time-select" role="group" aria-label={label}>
    <span aria-hidden="true">{label}</span>
    <SoftSelect ariaLabel={label+'年'} value={String(year)} options={years}
      onChange={y=>emit(Number(y),month,day)}/>
    <span aria-hidden="true">年</span>
    <SoftSelect ariaLabel={label+'月'} value={pad(month)} options={months}
      onChange={m=>emit(year,Number(m),day)}/>
    <span aria-hidden="true">月</span>
    <SoftSelect ariaLabel={label+'日'} value={pad(Math.min(day,dayCount))} options={days}
      onChange={d=>emit(year,month,Number(d))}/>
    <span aria-hidden="true">日</span>
    {match
      ?<button type="button" onClick={()=>onChange('')}>不限</button>
      :<span>不限</span>}
  </div>
}
