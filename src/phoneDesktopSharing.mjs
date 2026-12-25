// These grants belong to the desktop, not to the assistant-authored widget config.
import {centralSet,centralRemove,centralAssertNoLeftover} from './centralWriteGate.mjs'
export const desktopOrderKey='qijian.phone-desktop.order.v1'
export const desktopItemKey=(owner,id)=>JSON.stringify([owner,id])
const grantKey=(owner,id)=>'qijian.phone-desktop.audience.v1:'+desktopItemKey(owner,id)
function granted(storage,owner,id){
  try{const value=JSON.parse(storage.getItem(grantKey(owner,id))||'[]');return Array.isArray(value)?value:[]}catch{return []}
}
export function desktopPlayers(storage,owner,id,available){
  if(!available.includes(owner))return []
  const peers=granted(storage,owner,id)
  return [owner,...[...new Set(available)].filter(person=>person!==owner&&peers.includes(person))]
}
export function saveDesktopPlayers(storage,owner,id,available,shared){
  centralAssertNoLeftover(storage,'桌面共享授权保存')
  if(!available.includes(owner))throw Error('找不到应用所属助手')
  if(shared){
    const peers=[...new Set(available)].filter(person=>person!==owner)
    if(peers.length!==1)throw Error('共享只允许一位明确的同行助手')
    centralSet(storage,grantKey(owner,id),JSON.stringify(peers))
  }else centralRemove(storage,grantKey(owner,id))
}
export function orderDesktopItems(items,order){
  const remaining=new Map(items.map(item=>[item.key,item]))
  const first=[]
  for(const key of order){
    if(!remaining.has(key))continue
    first.push(remaining.get(key));remaining.delete(key)
  }
  return [...first,...remaining.values()]
}
