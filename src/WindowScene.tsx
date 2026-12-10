import {useState} from 'react'
import recordWindow from './assets/window-record.webp'
import flowerWindow from './assets/window-flowers.webp'

/** The window art is local and decorative, not an assistant avatar or chat data. */
export function WindowScene({flowers=false,themeArt}:{flowers?:boolean;themeArt?:string}){
  const [failed,setFailed]=useState<string>()
  const source=themeArt&&themeArt!==failed?themeArt:undefined
  return <img className="qj-window-art" data-window-art={flowers?'flowers':'record'} data-window-source={themeArt?'image':undefined} src={source||(flowers?flowerWindow:recordWindow)} onError={source?()=>setFailed(source):undefined} referrerPolicy="no-referrer"
    alt="" aria-hidden="true" draggable={false} decoding="async"/>
}
