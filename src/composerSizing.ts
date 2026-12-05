/** Use the same three-to-six-line composer in one-on-one chat and the circle. */
export function observeComposerSize(field:HTMLTextAreaElement|null) {
  const shell=field?.closest<HTMLElement>('.qj-preview'), composer=field?.closest<HTMLElement>('.qj-composer')
  if(!field||!shell||!composer)return
  const fit=()=>{
    if(!field.isConnected)return
    const style=getComputedStyle(field),line=parseFloat(style.lineHeight)||20
    const pad=(parseFloat(style.paddingTop)||0)+(parseFloat(style.paddingBottom)||0)
    const keyboard=parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-keyboard-height'))||0
    const usable=Math.min(shell.clientHeight,window.visualViewport?.height??window.innerHeight,window.innerHeight-keyboard)
    const max=usable<380?4:usable<480?5:6,min=usable<320?2:3
    field.style.height='0px'
    field.style.height=Math.max(pad+min*line,Math.min(field.scrollHeight,pad+max*line))+'px'
    shell.style.setProperty('--chat-composer-height',composer.offsetHeight+'px')
  }
  fit()
  const observer=new MutationObserver(fit)
  observer.observe(document.documentElement,{attributes:true,attributeFilter:['style','data-keyboard','data-keyboard-native']})
  window.addEventListener('resize',fit);window.visualViewport?.addEventListener('resize',fit)
  return ()=>{observer.disconnect();window.removeEventListener('resize',fit);window.visualViewport?.removeEventListener('resize',fit);shell.style.removeProperty('--chat-composer-height')}
}
