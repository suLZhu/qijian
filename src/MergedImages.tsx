import {useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react'
import {IconChevronDown} from './icons'
import './MergedImages.css'

// One cover only: the original attachment remains the press target, while
// tapping the stack opens the original ordered photo grid. The size follows
// the actual loaded thumbnail, not the width of the containing chat bubble.
export function MergedImageStack({count,cover,children,disabled=false,isClickSuppressed}:{count:number;cover:ReactNode;children:ReactNode[];disabled?:boolean;isClickSuppressed?:()=>boolean}){
  const [expanded,setExpanded]=useState(false)
  const [ratio,setRatio]=useState<number|null>(null)
  const coverRef=useRef<HTMLDivElement>(null)
  const readRatio=(img:HTMLImageElement|null)=>{
    if(!img?.naturalWidth||!img.naturalHeight)return
    setRatio(img.naturalWidth/img.naturalHeight)
  }
  useLayoutEffect(()=>{
    if(!expanded)readRatio(coverRef.current?.querySelector('img')||null)
  },[expanded])
  if(!expanded)return <div className="qj-merged-images is-stack" ref={coverRef}
      style={{'--qj-stack-ratio':ratio??.65} as CSSProperties}
      role="button" tabIndex={disabled?undefined:0} aria-expanded={false} aria-disabled={disabled||undefined}
      aria-label={'展开 '+count+' 张图片'}
      onLoadCapture={event=>{if(event.target instanceof HTMLImageElement)readRatio(event.target)}}
      onClick={event=>{event.stopPropagation();if(!disabled&&(event.detail===0||!isClickSuppressed?.()))setExpanded(true)}}
      onKeyDown={event=>{if(!disabled&&(event.key==='Enter'||event.key===' ')){event.preventDefault();event.stopPropagation();setExpanded(true)}}}>
    <div className="qj-merged-stack-top">{cover}</div>
    <span className="qj-merged-count" aria-hidden="true">{count}张</span>
  </div>
  return <div className="qj-merged-images is-expanded">
    <div className="qj-merged-grid">{children}</div>
    <button type="button" className="qj-merged-toggle" aria-expanded={true}
      onClick={event=>{event.stopPropagation();setExpanded(false)}}>
      收起<IconChevronDown size={13}/>
    </button>
  </div>
}
