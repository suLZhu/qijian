// 37：自有页面的日期/下拉不用安卓原生白框，换跟主题变量走的自绘选择器。
import {useState} from 'react'
import './ThemedFields.css'
import {IconChevronDown,IconChevronRight} from './icons'

const pad=(n:number)=>String(n).padStart(2,'0')

export function DateField({value,onChange,ariaLabel}:{value:string;onChange:(value:string)=>void;ariaLabel?:string}){
  const [open,setOpen]=useState(false)
  const now=new Date()
  const match=value.match(/^(\d{4})-(\d{2})-(\d{2})/)
  const [cursor,setCursor]=useState(()=>({y:match?+match[1]:now.getFullYear(),m:match?+match[2]:now.getMonth()+1}))
  const days=new Date(cursor.y,cursor.m,0).getDate()
  const lead=(new Date(cursor.y,cursor.m-1,1).getDay()+6)%7
  const move=(delta:number)=>setCursor(({y,m})=>{
    const next=new Date(y,m-1+delta,1)
    return {y:next.getFullYear(),m:next.getMonth()+1}
  })
  return <>
    <button type="button" className="qj-themed-field" aria-label={ariaLabel} aria-haspopup="dialog"
      onClick={()=>{if(match)setCursor({y:+match[1],m:+match[2]});setOpen(true)}}>
      <span>{value||'选择日期'}</span><IconChevronDown size={15}/>
    </button>
    {open&&<div className="qj-pick-scrim" onClick={event=>{if(event.target===event.currentTarget)setOpen(false)}}>
      <div className="qj-pick-panel" role="dialog" aria-modal="true" aria-label={ariaLabel||'设置日期'}>
        <p className="qj-pick-title">设置日期</p>
        <div className="qj-pick-head"><b>{cursor.y} 年 {cursor.m} 月</b>
          <span className="qj-pick-nav">
            <button type="button" className="qj-icon qj-pick-prev" aria-label="上个月" onClick={()=>move(-1)}><IconChevronRight size={15}/></button>
            <button type="button" className="qj-icon" aria-label="下个月" onClick={()=>move(1)}><IconChevronRight size={15}/></button>
          </span>
        </div>
        <div className="qj-pick-week">{['一','二','三','四','五','六','日'].map(day=><span key={day}>{day}</span>)}</div>
        <div className="qj-pick-days">
          {Array.from({length:lead},(_,index)=><span key={'lead'+index}/>)}
          {Array.from({length:days},(_,index)=>index+1).map(day=>{
            const next=`${cursor.y}-${pad(cursor.m)}-${pad(day)}`
            const today=now.getFullYear()===cursor.y&&now.getMonth()+1===cursor.m&&now.getDate()===day
            return <button type="button" key={day} aria-pressed={value===next}
              className={'qj-pick-cell'+(today?' qj-pick-today':'')}
              onClick={()=>{onChange(next);setOpen(false)}}>{day}</button>
          })}
        </div>
        <div className="qj-pick-actions">
          <button type="button" onClick={()=>setOpen(false)}>取消</button>
        </div>
      </div>
    </div>}
  </>
}

export function SelectField({value,options,onChange,ariaLabel}:{
  value:string
  options:{value:string;label:string}[]
  onChange:(value:string)=>void
  ariaLabel?:string
}){
  const [open,setOpen]=useState(false)
  const current=options.find(option=>option.value===value)
  return <>
    <button type="button" className="qj-themed-field" aria-label={ariaLabel} aria-haspopup="listbox" onClick={()=>setOpen(true)}>
      <span>{current?.label||value}</span><IconChevronDown size={15}/>
    </button>
    {open&&<div className="qj-pick-scrim" onClick={event=>{if(event.target===event.currentTarget)setOpen(false)}}>
      <div className="qj-pick-panel" role="dialog" aria-modal="true" aria-label={ariaLabel||'选择'}>
        <p className="qj-pick-title">{ariaLabel||'选择'}</p>
        <div className="qj-pick-list" role="listbox">
          {options.map(option=><button type="button" key={option.value} role="option" aria-selected={option.value===value}
            aria-pressed={option.value===value} className="qj-pick-option"
            onClick={()=>{onChange(option.value);setOpen(false)}}>{option.label}</button>)}
        </div>
        <div className="qj-pick-actions">
          <button type="button" onClick={()=>setOpen(false)}>取消</button>
        </div>
      </div>
    </div>}
  </>
}
