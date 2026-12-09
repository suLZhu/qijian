import {Capacitor,registerPlugin} from '@capacitor/core'

const bridgeName='QijianChatThumbnails'
const disk=registerPlugin<{
  read(options:{key:string}):Promise<{image?:string}>
  write(options:{key:string;image:string}):Promise<void>
  prune():Promise<void>
}>(bridgeName)
const allowed=/^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/i
const stillOrAnimated=/^data:image\/(jpeg|jpg|webp|gif|png|avif);base64,/i
const limit=180*1024
let lastSweep=0

function supported(){return Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable(bridgeName)}
async function diskKey(scope:string,ref:string){
  if(!ref.startsWith('/api/attachments/')||!globalThis.crypto?.subtle)return ''
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([scope,ref])))
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('')
}
function asThumbnail(url:string):Promise<string>{
  if(!stillOrAnimated.test(url))return Promise.resolve('')
  return new Promise(resolve=>{
    const image=new Image()
    const done=(value:string)=>{clearTimeout(timer);image.onload=image.onerror=null;image.src='';resolve(value)}
    const timer=setTimeout(()=>done(''),2500)
    image.onerror=()=>done('')
    image.onload=()=>{
      try{
        const scale=Math.min(1,640/Math.max(image.naturalWidth,image.naturalHeight,1))
        const canvas=document.createElement('canvas')
        canvas.width=Math.max(1,Math.round(image.naturalWidth*scale))
        canvas.height=Math.max(1,Math.round(image.naturalHeight*scale))
        const context=canvas.getContext('2d')
        if(!context){done('');return}
        // The original GIF/WebP keeps its frames; only the temporary vision copy is still.
        context.drawImage(image,0,0,canvas.width,canvas.height)
        const outputs=[canvas.toDataURL('image/webp',.78)]
        if(!allowed.test(outputs[0])||outputs[0].length>limit)outputs.push(canvas.toDataURL('image/jpeg',.72))
        done(outputs.find(x=>x.length<=limit&&allowed.test(x))||'')
      }catch{done('')}
    }
    image.src=url
  })
}
export async function cacheSentChatThumbnails(scope:string,attachments:{assetId?:string;type?:string;dataUrl?:string}[]){
  if(!supported())return
  // Decode serially so choosing several photos does not spike WebView memory.
  for(const a of attachments){
    if(!a.assetId||!a.type?.startsWith('image/')||!a.dataUrl)continue
    try{
      const key=await diskKey(scope,'/api/attachments/'+encodeURIComponent(a.assetId))
      if(!key)continue
      const image=await asThumbnail(a.dataUrl)
      if(image)await disk.write({key,image})
    }catch{/* Cache is optional: it must never block or reject sending. */}
  }
}
export async function readChatThumbnail(scope:string,ref:string){
  if(!supported())return ''
  let timer:ReturnType<typeof setTimeout>|undefined
  try{
    const key=await diskKey(scope,ref)
    if(!key)return ''
    const result=await Promise.race([disk.read({key}),new Promise<{image?:string}>(resolve=>{timer=setTimeout(()=>resolve({}),180)})])
    const image=result.image||''
    return image.length<=limit&&allowed.test(image)?image:''
  }catch{return ''}finally{if(timer)clearTimeout(timer)}
}
export function maintainChatThumbnails(){
  if(!supported()||Date.now()-lastSweep<6*3600_000)return
  lastSweep=Date.now()
  void disk.prune().catch(()=>{lastSweep=0})
}
