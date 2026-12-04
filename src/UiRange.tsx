import type {CSSProperties} from 'react'
import './uiTokens.css'

export function UiRange({label,min,max,step,value,onChange,unit,className=''}:{
  label:string;min:number;max:number;step:number;value:number;onChange:(value:number)=>void;unit:string;className?:string
}){
  const interval=Math.max(1,Math.round((max-min)/step))
  const progress=Math.max(0,Math.min(100,100*(value-min)/(max-min)))
  return <label className={`qj-range ${className}`}>
    <span>{label}</span>
    <span className="qj-range-control" style={{'--qj-range-progress':`${progress}%`} as CSSProperties}>
      <span className="qj-range-rail" aria-hidden="true">
        <span className="qj-range-track"><span className="qj-range-fill"/></span>
        <span className="qj-range-marks">{Array.from({length:interval+1},(_,index)=><i key={index}/>)}</span>
        <span className="qj-range-thumb"/>
      </span>
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value}
        onChange={event=>onChange(Number(event.currentTarget.value))}/>
    </span>
    <output>{value}{unit}</output>
  </label>
}
