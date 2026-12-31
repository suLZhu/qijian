import {useState,type ReactNode} from 'react'
import {IconChevronDown} from './icons'
import './MergedImages.css'

// 聊天合并展示（顾惟 2026-12-31）：一次发超过 3 张图合并成一组
// 叠卡，不是朋友圈九宫格。收起时只露第一张、后面叠着边，点
// 「展开 N」看全部（点图看大图），再点收起。不刷一长条。
export function MergedImageStack({count,children}:{count:number;children:ReactNode[]}){
  const [expanded,setExpanded]=useState(false)
  if(!expanded)return <div className="qj-merged-images is-stack">
    <div className="qj-merged-stack-top">{children[0]}</div>
    <button type="button" className="qj-merged-toggle" aria-expanded={false}
      onClick={event=>{event.stopPropagation();setExpanded(true)}}>
      展开 {count}<IconChevronDown size={13}/>
    </button>
  </div>
  return <div className="qj-merged-images is-expanded">
    <div className="qj-merged-grid">{children}</div>
    <button type="button" className="qj-merged-toggle" aria-expanded={true}
      onClick={event=>{event.stopPropagation();setExpanded(false)}}>
      收起<IconChevronDown size={13}/>
    </button>
  </div>
}
