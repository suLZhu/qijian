import recordWindow from './assets/window-record.webp'
import flowerWindow from './assets/window-flowers.webp'

/** The window art is local and decorative, not an assistant avatar or chat data. */
export function WindowScene({flowers=false}:{flowers?:boolean}){
  return <img className="qj-window-art" data-window-art={flowers?'flowers':'record'} src={flowers?flowerWindow:recordWindow}
    alt="" aria-hidden="true" draggable={false} decoding="async"/>
}
