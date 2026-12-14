// Use the already-adjusted chat shell as the only height budget. Measure
// wrapping offscreen so the focused textarea never collapses to zero.
const copiedMetrics=[
  'font-family','font-size','font-style','font-weight','font-stretch','font-variant',
  'font-kerning','font-feature-settings','font-variation-settings','line-height',
  'letter-spacing','word-spacing','text-indent','text-transform','text-size-adjust',
  'white-space','overflow-wrap','word-break','tab-size','direction',
  'padding-block-start','padding-block-end','padding-inline-start','padding-inline-end',
] as const
const px=(s:string)=>parseFloat(s)||0

export function observeComposerSize(field:HTMLTextAreaElement|null) {
  const shell=field?.closest<HTMLElement>('.qj-preview'),composer=field?.closest<HTMLElement>('.qj-composer')
  if(!field||!shell||!composer)return
  let raf=0
  const fit=()=>{
    if(!field.isConnected||!field.clientWidth)return
    const style=getComputedStyle(field),line=px(style.lineHeight)||20
    const padding=px(style.paddingTop)+px(style.paddingBottom)
    const borders=px(style.borderTopWidth)+px(style.borderBottomWidth)
    const usable=shell.clientHeight
    const max=usable<380?4:usable<480?5:6,min=field.closest('.qj-compact-compose-box')?1:usable<320?2:3
    const padToLines=(lines:number)=>padding+lines*line
    let height=padToLines(min)
    if(field.value){
      const probe=document.createElement('textarea')
      probe.tabIndex=-1
      probe.setAttribute('aria-hidden','true')
      probe.wrap=field.wrap
      for(const key of copiedMetrics)probe.style.setProperty(key,style.getPropertyValue(key))
      Object.assign(probe.style,{position:'absolute',visibility:'hidden',pointerEvents:'none',overflow:'hidden',
        boxSizing:'border-box',inset:'0 auto auto 0',width:field.clientWidth+'px',height:'0px',minHeight:'0px',
        maxHeight:'none',margin:'0',border:'0',resize:'none'})
      probe.value=field.value
      document.body.append(probe)
      try{height=Math.max(height,Math.min(probe.scrollHeight,padToLines(max)))}
      finally{probe.remove()}
    }
    const next=(height+(style.boxSizing==='border-box'?borders:-padding))+'px'
    if(field.style.height!==next)field.style.height=next
    const rowHeight=composer.offsetHeight+'px'
    if(shell.style.getPropertyValue('--chat-composer-height')!==rowHeight)shell.style.setProperty('--chat-composer-height',rowHeight)
  }
  const schedule=()=>{if(!raf)raf=requestAnimationFrame(()=>{raf=0;fit()})}
  fit()
  const resize=typeof ResizeObserver==='undefined'?null:new ResizeObserver(schedule)
  resize?.observe(shell)
  const theme=new MutationObserver(schedule)
  theme.observe(document.documentElement,{attributes:true,attributeFilter:['style','class','data-keyboard','data-keyboard-native']})
  document.fonts?.addEventListener('loadingdone',schedule)
  if(!resize)window.addEventListener('resize',schedule)
  return ()=>{
    cancelAnimationFrame(raf)
    resize?.disconnect()
    theme.disconnect()
    document.fonts?.removeEventListener('loadingdone',schedule)
    if(!resize)window.removeEventListener('resize',schedule)
    shell.style.removeProperty('--chat-composer-height')
  }
}
