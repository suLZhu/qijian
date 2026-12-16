import type {CSSProperties} from 'react'

export type AvatarFrameTheme='flower'|'crayon'|'radio'|'night'|'pig'
type FramePerson='guwei'|'yan'|'shuo'
const art=import.meta.glob<string>('./assets/avatar-frames/*.svg',{eager:true,query:'?url',import:'default'})

export function avatarFrameThemeForPack(id?:string):AvatarFrameTheme|undefined{
  switch(id){
    case undefined: case '': return 'flower'
    case 'qijian-crayon-childbook': return 'crayon'
    case 'qijian-rain-radio': return 'radio'
    case 'qijian-night-white': return 'night'
    case 'qijian-pig-claw': return 'pig'
    default: return undefined // do not add art to imported themes
  }
}
export function avatarFrameProps(theme:AvatarFrameTheme|undefined,name:string,mine=false,round=false,assistantId=''){
  const label=name.trim()
  // Match by stable assistant id first: renaming (or the emulator's 1号)
  // must not drop the frame. Display-name match stays as a fallback.
  const person:FramePerson|undefined=mine?'guwei':assistantId==='assistant-yanweixi'?'yan':assistantId==='assistant-yanshuo'?'shuo':label==='晏未晞'||label==='小晏'?'yan':label==='言朔'?'shuo':undefined
  if(!theme||!person)return {}
  const key=theme+'-'+person+(round?'-round':'')
  const url=art['./assets/avatar-frames/'+key+'.svg']
  return url?{'data-avatar-frame':key,style:{'--qj-avatar-frame-art':`url("${url}")`} as CSSProperties}:{}
}
