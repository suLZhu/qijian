import type {CSSProperties} from 'react'
import './uiTokens.css'

export function UiRange({label,min,max,step,value,onChange,unit,className=''}:{
  label:string;min:number;max:number;step:number;value:number;onChange:(value:number)=>void;unit:string;className?:string
}){
  return <label className={`qj-range ${className}`}>
    <span>{label}</span>
    <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
      style={{'--qj-step':`${100*step/(max-min)}%`} as CSSProperties}
      onChange={event=>onChange(Number(event.currentTarget.value))}/>
    <output>{value}{unit}</output>
  </label>
}
