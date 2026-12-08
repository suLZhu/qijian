import {useEffect,useRef,useState,type CompositionEvent,type KeyboardEvent,type PointerEvent,type RefObject} from 'react'

/** The send gesture owns native candidate commitment in both chat composers. */
export function useChatComposerIme(field:RefObject<HTMLTextAreaElement|null>,onDraftChange:((value:string)=>void)|undefined,resetKey:string){
  const composing=useRef(false)
  const [active,setActive]=useState(false)
  const set=(value:boolean)=>{composing.current=value;setActive(value)}
  useEffect(()=>{set(false)},[resetKey])
  return {
    active,
    fieldEvents:{
      onCompositionStart:()=>set(true),
      onCompositionEnd:(event:CompositionEvent<HTMLTextAreaElement>)=>{onDraftChange?.(event.currentTarget.value);set(false)},
    },
    preserveFocus(event:PointerEvent<HTMLButtonElement>){
      if(document.activeElement===field.current)event.preventDefault()
    },
    enterSends(event:KeyboardEvent<HTMLTextAreaElement>){
      return event.key==='Enter'&&!event.shiftKey&&!composing.current&&!event.nativeEvent.isComposing&&event.keyCode!==229
    },
    readText(fallback:string):string|Promise<string>{
      const input=field.current
      if(!input||!composing.current)return input?.value??fallback
      return new Promise<string>(resolve=>{
        let timer:number
        const done=()=>{
          window.clearTimeout(timer);input.removeEventListener('compositionend',done)
          const committed=input.value
          window.setTimeout(()=>{
            if(field.current===input)set(false)
            resolve(input.value||committed)
          },0)
        }
        input.addEventListener('compositionend',done,{once:true})
        timer=window.setTimeout(done,110)
        input.blur()
      })
    },
  }
}
