import {Capacitor} from '@capacitor/core'
import {useLayoutEffect,useRef,useState} from 'react'
import ink from './assets/qijian-wordmark.png'
import pale from './assets/qijian-wordmark-light.png'

/** This wordmark is artwork, not a themed action icon. Android paints it as
 *  an ordinary bitmap, without an SVG filter or a mask on its media layer. */
export function QijianWordmark() {
  const logo=useRef<HTMLImageElement>(null)
  const [inverse,setInverse]=useState(false)
  const bitmap=Capacitor.getPlatform()==='android'
    || !(globalThis.CSS?.supports('mask-image','url("glyph.png")')||globalThis.CSS?.supports('-webkit-mask-image','url("glyph.png")'))
  useLayoutEffect(()=>{
    if(!bitmap||!logo.current)return
    let node:HTMLElement|null=logo.current.parentElement
    while(node){
      const rgb=getComputedStyle(node).backgroundColor.match(/^rgba?\(([^)]+)\)/)?.[1].split(',').map(Number)
      if(rgb&&(rgb[3]??1)>.65){setInverse(.2126*rgb[0]+.7152*rgb[1]+.0722*rgb[2]<132);break}
      node=node.parentElement
    }
  })
  return bitmap
    ? <img ref={logo} className="qj-wordmark" width={184} height={90} src={inverse?pale:ink} alt="栖间" aria-label="栖间" draggable={false}/>
    : <span className="qj-wordmark qj-wordmark-mask" role="img" aria-label="栖间"/>
}
