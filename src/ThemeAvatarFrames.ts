import type {CSSProperties} from 'react'

// 226：头像框美术随主题走——花笺/夜白内置在主包，蜡笔/噗叽/晴空的框
// 在各自主题包的 avatarFrames 里，导入后才有。机制（按人选框、圆/方）
// 是共用的，留主包。
export type AvatarFrameTheme='flower'|'night'|Record<string,string>
type FramePerson='guwei'|'yan'|'shuo'
const art=import.meta.glob<string>('./assets/avatar-frames/*.svg',{eager:true,query:'?url',import:'default'})

export function avatarFrameThemeForPack(pack?:{id?:string;avatarFrames?:Record<string,string>}|null):AvatarFrameTheme|undefined{
  if(pack?.avatarFrames&&Object.keys(pack.avatarFrames).length)return pack.avatarFrames
  switch(pack?.id){
    case undefined: case '': return 'flower'
    case 'qijian-night-white': return 'night'
    default: return undefined // do not add art to imported themes without frames
  }
}
export function avatarFrameProps(theme:AvatarFrameTheme|undefined,name:string,mine=false,round=false,assistantId=''){
  const label=name.trim()
  // Match by stable assistant id first: renaming (or the emulator's 1号)
  // must not drop the frame. Display-name match stays as a fallback.
  const person:FramePerson|undefined=mine?'guwei':assistantId==='assistant-yanweixi'?'yan':assistantId==='assistant-yanshuo'?'shuo':label==='晏未晞'||label==='小晏'?'yan':label==='言朔'?'shuo':undefined
  if(!theme||!person)return {}
  if(typeof theme==='object'){
    const url=theme[person+(round?'Round':'')]||theme[person]
    return url?{'data-avatar-frame':person+(round?'-round':''),style:{'--qj-avatar-frame-art':`url("${url}")`} as CSSProperties}:{}
  }
  const key=theme+'-'+person+(round?'-round':'')
  const url=art['./assets/avatar-frames/'+key+'.svg']
  return url?{'data-avatar-frame':key,style:{'--qj-avatar-frame-art':`url("${url}")`} as CSSProperties}:{}
}
