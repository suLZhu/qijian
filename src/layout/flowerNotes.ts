const motifs=['peony','willow','sleeping-cat','butterfly'] as const
type Motif=(typeof motifs)[number]|'lily-of-the-valley'

/** Assign a small print from the actual route, never from render time or assistant identity. */
function detailMotif(section:string,tab?:string,detail?:string):Motif {
  // Use high bits so nearby labels don't pick the same tile solely from the
  // final character. Keys are existing settings labels, not persisted state.
  let hash=2166136261
  for(const ch of [section,tab===section?'':tab,detail].filter(Boolean).join('\0')){
    hash=Math.imul(hash^ch.charCodeAt(0),16777619)
  }
  return motifs[hash>>>30] ?? motifs[0]
}

/** Presentation only: canonical navigation keys and user appearance prefs stay unchanged. */
export function defaultFlower(view:string,section:string|null|undefined,followsDefault:boolean,phoneApp:boolean,memoryTab:string,settingTab?:string,detail?:string):Motif|undefined {
  if(view==='settings')return section?detailMotif(section,settingTab,detail):'willow'
  if(view==='theme')return 'peony'
  if(view==='home')return 'willow'
  if(view==='circle')return 'lily-of-the-valley'
  if(view==='circle-chat')return 'willow'
  if(!followsDefault)return undefined
  switch(view){
    case 'phone':return phoneApp?'sleeping-cat':'peony'
    case 'chat':return 'willow'
    case 'phone-call':return 'butterfly'
    case 'phone-mood':return 'butterfly'
    case 'album':return 'peony'
    case 'memory-space':return memoryTab==='dream'?'sleeping-cat':'willow'
    case 'profile':return 'sleeping-cat'
  }
}

/** Dense tabs keep the mark low; lighter controls can share the upper or middle space. */
export function settingsReliefPlacement(section:string|null|undefined, tab:string, detail?:string):'top'|'middle'|'bottom'{
  if(detail&&detail!==section)return /订阅|聚合/.test(detail)?'middle':'bottom'
  if(section==='外观与主题'||tab==='聊天展示'||tab==='听觉')return 'top'
  if(['信息注入','生图','语音','自主生活','关于栖间'].includes(tab))return 'middle'
  return 'bottom'
}
