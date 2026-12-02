import {IconBook} from '../icons'
export function MemoryWidget({open}:{open:()=>void}){
  return <button type="button" className="phone-widget phone-icon-widget" onClick={open}><IconBook size={21}/><span>记忆空间</span></button>
}
