import {Capacitor,registerPlugin,type PluginListenerHandle} from '@capacitor/core'

type CallEvent={id:string;type:'connected'|'listening'|'muted'|'utterance'|'playing'|'played'|'interrupted'|'error'|'ended'|'restore';value:string;turn:number}
type CallCommand={id:string;op:'mute'|'speaker'|'finish'|'play'|'next'|'interrupt'|'avatar';enabled?:boolean;turn?:number;data?:string;stream?:boolean}
export const nativePhone=registerPlugin<{
  start(options:{id:string;name:string;surface?:string;ink?:string;line?:string}):Promise<{overlay:boolean}>
  stop(options:{id:string}):Promise<void>
  command(options:CallCommand):Promise<void>
  overlayStatus():Promise<{enabled:boolean}>
  overlaySettings():Promise<{enabled:boolean}>
  addListener(event:'call',listener:(message:CallEvent)=>void):Promise<PluginListenerHandle>
}>('QijianPhoneCall')
export const hasNativePhone=()=>Capacitor.getPlatform()==='android'&&Capacitor.isPluginAvailable('QijianPhoneCall')
export type {CallEvent,CallCommand}

/** Only pass bounded pixels from the avatar already displayed by the app; never fetch a URL in the service. */
export function avatarPixels(node:HTMLImageElement){
  if(!node.complete||!node.naturalWidth||!node.naturalHeight)return ''
  try{
    const canvas=document.createElement('canvas')
    canvas.width=canvas.height=96
    const size=Math.min(node.naturalWidth,node.naturalHeight)
    canvas.getContext('2d')?.drawImage(node,(node.naturalWidth-size)/2,(node.naturalHeight-size)/2,size,size,0,0,96,96)
    return canvas.toDataURL('image/jpeg',.83).split(',')[1]||''
  }catch{return ''} // External images without CORS keep the initial as a safe fallback.
}
export function colorForNative(node:Element,property:string){
  const value=getComputedStyle(node).getPropertyValue(property).trim()
  if(/^#[a-f\d]{6}$/i.test(value))return value
  if(/^#[a-f\d]{3}$/i.test(value))return '#'+[...value.slice(1)].map(v=>v+v).join('')
  // Resolve CSS colors (including token aliases and color-mix) through a single pixel.
  if(!CSS.supports('color',value))return undefined
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=1
  const context=canvas.getContext('2d')
  if(!context)return undefined
  context.fillStyle=value;context.fillRect(0,0,1,1)
  const [r,g,b,a]=context.getImageData(0,0,1,1).data
  return a<235?undefined:'#'+[r,g,b].map(x=>x.toString(16).padStart(2,'0')).join('')
}
export async function callAudioBase64(blob:Blob){
  if(!blob.size||blob.size>6*1024*1024)throw Error('助手已回复，但语音为空或太长。')
  const bytes=new Uint8Array(await blob.arrayBuffer())
  // Multiples of three avoid internal base64 padding.
  let encoded=''
  for(let i=0;i<bytes.length;i+=12288)encoded+=btoa(String.fromCharCode(...bytes.subarray(i,i+12288)))
  return encoded
}
