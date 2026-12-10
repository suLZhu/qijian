import {useId,useLayoutEffect,useRef,useState,type KeyboardEvent} from 'react'
import {IconCheck, IconChevronDown} from './icons'
import {pushBackHandler} from './backStack.mjs'
import './SoftSelect.css'

export type SoftOption = { value: string; label: string; disabled?: boolean }

// Render under the trigger to retain its theme and modal focus ownership.
export function SoftSelect({ value, options, onChange, ariaLabel, className = '', placeholder = '请选择', disabled = false, iconOnly = false }: {
  value: string
  options: SoftOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
  placeholder?: string
  disabled?: boolean
  iconOnly?: boolean
}) {
  const [open,setOpen]=useState(false)
  const [placement,place]=useState<{left:number;anchor:number;width:number;space:number;above:boolean}|null>(null)
  const menuId=useId()
  const ref=useRef<HTMLDivElement>(null)
  const menuRef=useRef<HTMLDivElement>(null)
  const triggerRef=useRef<HTMLButtonElement>(null)
  const keyboardOpen=useRef(false)
  const hide=(restoreFocus=false)=>{
    setOpen(false)
    if(restoreFocus)triggerRef.current?.focus({preventScroll:true})
  }
  const items=()=>Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')||[])
  const move=(event:KeyboardEvent<HTMLDivElement>)=>{
    if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return
    if(event.key==='Home'||event.key==='End'){if(!open)return}
    event.preventDefault()
    if(!open){
      keyboardOpen.current=true
      setOpen(true)
      return
    }
    const rows=items(),index=rows.indexOf(document.activeElement as HTMLButtonElement)
    if(!rows.length)return
    const to=event.key==='Home'?0:event.key==='End'?rows.length-1:event.key==='ArrowUp'?(index<=0?rows.length-1:index-1):(index+1)%rows.length
    rows[to].focus()
  }
  useLayoutEffect(()=>{
    if(!open||disabled)return
    const trigger=triggerRef.current
    if(!trigger)return
    let raf=0
    const viewport=window.visualViewport
    const reposition=()=>{
      const rect=trigger.getBoundingClientRect(),root=document.documentElement
      const control=parseFloat(getComputedStyle(trigger).getPropertyValue('--ui-control-height'))||rect.height
      const gutter=parseFloat(getComputedStyle(trigger).getPropertyValue('--space-1'))||0
      const leftEdge=(viewport?.offsetLeft||0)+gutter,rightEdge=(viewport?.offsetLeft||0)+(viewport?.width??window.innerWidth)-gutter
      const top=(viewport?.offsetTop||0)+gutter
      const keyboard=root.dataset.keyboardNative==='open'?(parseFloat(root.style.getPropertyValue('--app-keyboard-height'))||0):0
      const bottom=Math.min((viewport?.offsetTop||0)+(viewport?.height??window.innerHeight),window.innerHeight-keyboard)-gutter
      const aboveAnchor=Math.min(rect.top,bottom),belowAnchor=Math.max(rect.bottom,top)
      const below=bottom-belowAnchor,above=aboveAnchor-top
      const dropUp=below<control*4&&above>below
      const width=Math.max(0,Math.min(rightEdge-leftEdge,Math.max(rect.width,control*5)))
      const left=Math.max(leftEdge,Math.min(rect.left,rightEdge-width))
      const next={left,width,space:Math.max(0,dropUp?above:below),anchor:dropUp?aboveAnchor:belowAnchor,above:dropUp}
      place(old=>old&&old.left===next.left&&old.width===next.width&&old.space===next.space&&old.anchor===next.anchor&&old.above===next.above?old:next)
    }
    const update=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(reposition)}
    reposition()
    const focusFrame=requestAnimationFrame(()=>{
      if(!keyboardOpen.current)return
      keyboardOpen.current=false
      const rows=items()
      const selected=rows.find(item=>item.getAttribute('aria-selected')==='true')||rows[0]
      selected?.focus()
    })
    const unregister=pushBackHandler(()=>{hide(true);return true})
    const close=(event:Event)=>{
      if(!ref.current?.contains(event.target as Node))hide()
    }
    const keydown=(event:globalThis.KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();hide(true)}
    }
    document.addEventListener('pointerdown',close)
    document.addEventListener('focusin',close)
    document.addEventListener('keydown',keydown)
    window.addEventListener('scroll',update,true)
    window.addEventListener('resize',update)
    window.addEventListener('aihome:insets',update)
    viewport?.addEventListener('resize',update)
    viewport?.addEventListener('scroll',update)
    const observer=new ResizeObserver(update)
    observer.observe(trigger)
    return ()=>{
      unregister();observer.disconnect();cancelAnimationFrame(raf);cancelAnimationFrame(focusFrame)
      document.removeEventListener('pointerdown',close);document.removeEventListener('focusin',close);document.removeEventListener('keydown',keydown)
      window.removeEventListener('scroll',update,true);window.removeEventListener('resize',update);window.removeEventListener('aihome:insets',update)
      viewport?.removeEventListener('resize',update);viewport?.removeEventListener('scroll',update)
    }
  },[disabled,open])
  useLayoutEffect(()=>{if(disabled&&open)setOpen(false)},[disabled,open])
  const current=options.find(option=>option.value===value)
  return <div ref={ref} className={'soft-select'+(className?' '+className:'')+(iconOnly?' soft-select-icon-only':'')} onKeyDown={move}>
    <button ref={triggerRef} type="button" className="soft-select-trigger" aria-label={ariaLabel}
      aria-haspopup="listbox" aria-expanded={open&&!disabled} aria-controls={open&&!disabled?menuId:undefined} disabled={disabled}
      onClick={()=>open?hide():setOpen(true)}>
      {!iconOnly&&<span>{current?.label||placeholder}</span>}<i aria-hidden="true"><IconChevronDown size={13}/></i>
    </button>
    {open&&!disabled&&<div ref={menuRef} id={menuId} className={'soft-select-menu'+(placement?.above?' drop-up':'')} role="listbox" aria-label={ariaLabel}
      style={placement?{left:placement.left,top:'calc('+placement.anchor+'px '+(placement.above?'-':'+')+' var(--space-1))',width:placement.width,
        maxHeight:'min(max(0px, calc('+placement.space+'px - var(--space-1))), calc(var(--ui-row-height) * 6))'}:{visibility:'hidden'}}>
      {!options.length&&<p className="soft-select-empty">暂无选项</p>}
      {options.map(option=><button type="button" role="option" aria-selected={option.value===value} key={option.value}
        disabled={option.disabled} tabIndex={-1} className={'soft-select-option'+(option.value===value?' active':'')}
        title={option.label}
        onClick={event=>{
          // Cancel label activation before unmounting this button, otherwise
          // nested select fields may synthesize a second click on the trigger.
          event.preventDefault()
          event.stopPropagation()
          hide(true)
          onChange(option.value)
        }}>
        <span>{option.label}</span>{option.value===value&&<b aria-hidden="true"><IconCheck size={13}/></b>}
      </button>)}
    </div>}
  </div>
}
