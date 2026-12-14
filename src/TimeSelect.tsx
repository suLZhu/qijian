import {SoftSelect} from './SoftSelect'
import './TimeSelect.css'

const pad=(n:number)=>String(n).padStart(2,'0')
const hours=Array.from({length:24},(_,n)=>({value:pad(n),label:String(n)}))
const minutes=Array.from({length:60},(_,n)=>({value:pad(n),label:pad(n)}))

// 几点几分两个下拉，不用系统时钟圆盘。
export function TimeSelect({label,value,onChange,className=''}:{label:string;value:string;onChange:(value:string)=>void;className?:string}){
  const match=/^(\d{1,2}):(\d{2})/.exec(value||'')
  const hour=match?pad(Math.min(23,Number(match[1]))):'09'
  const minute=match?pad(Math.min(59,Number(match[2]))):'00'
  return <div className={'qj-time-select '+className} role="group" aria-label={label}>
    <SoftSelect ariaLabel={label+'几点'} value={hour} options={hours} onChange={h=>onChange(h+':'+minute)}/>
    <span aria-hidden="true">点</span>
    <SoftSelect ariaLabel={label+'几分'} value={minute} options={minutes} onChange={m=>onChange(hour+':'+m)}/>
    <span aria-hidden="true">分</span>
  </div>
}
