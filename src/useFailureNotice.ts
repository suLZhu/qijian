import {useCallback,useRef,useState} from 'react'
import {recordUserNotice} from './safeMode.mjs'

// 内联失败提示统一进诊断：组件里的报错离开页面就消失，
// 非空失败文案落 recordUserNotice（设置 → 诊断 → 应用报错
// 能找到原文）；清空不记。成功提示不要用这个钩子。
export function useFailureNotice(source:string,initial=''){
  const [text,setText]=useState(initial)
  const current=useRef(initial)
  const set=useCallback((next:string|((prev:string)=>string))=>{
    const value=typeof next==='function'?next(current.current):next
    current.current=value
    if(value&&value!==text)recordUserNotice(value,'短暂提示 · '+source)
    setText(value)
  },[source,text])
  return [text,set] as const
}

// 成功/失败共用一个 notice 时，失败处走这个：记录后原样返回，
// setNotice(recordFailure(text,'来源'))。成功文案不要包。
export function recordFailure(text:string,source:string){
  if(text)recordUserNotice(text,'短暂提示 · '+source)
  return text
}
