// The Android bridge revalidates HTTPS hosts/paths, response status and size.
// A CDN's bitmap error page must not fall through to a direct WebView image.
const imageBridge=()=>(globalThis as typeof globalThis & {AiHomeSystem?:{loadPosterSticker?:(id:string,url:string)=>boolean}}).AiHomeSystem

export function usesCheckedPostimage(src:string){
  return !!imageBridge()?.loadPosterSticker&&/^https:\/\/i\.postimg\.cc\/[a-z0-9]+\/[a-z0-9_.%()-]+\.(?:jpg|jpeg|png|gif|webp)$/i.test(src)&&src.length<=2048
}

export function readCheckedImage(src:string,signal:AbortSignal):Promise<string>{
  const bridge=imageBridge()
  if(!bridge?.loadPosterSticker||signal.aborted)return Promise.resolve('')
  return new Promise(resolve=>{
    const id=globalThis.crypto?.randomUUID?.()??String(Date.now())+'-'+Math.random().toString(36).slice(2)
    const done=(value='')=>{
      clearTimeout(timer)
      signal.removeEventListener('abort',abort)
      window.removeEventListener('qijian:poster-sticker',receive)
      resolve(value)
    }
    const abort=()=>done()
    const receive=(event:Event)=>{
      const d=(event as CustomEvent<{id:string;data:string}>).detail
      if(d?.id===id)done(/^data:image\/(?:png|jpe?g|gif|webp);base64,[\w+/]+={0,2}$/i.test(d.data)&&d.data.length<3_000_000?d.data:'')
    }
    const timer=window.setTimeout(abort,8500)
    signal.addEventListener('abort',abort,{once:true})
    window.addEventListener('qijian:poster-sticker',receive)
    try{if(!bridge.loadPosterSticker!(id,src))done()}catch{done()}
  })
}

// Share successful bytes for the current app session. Only cache checked image
// payloads; a failed host response must remain retryable without clearing chats.
const cache=new Map<string,string>()
const pending=new Map<string,Promise<string>>()
let cacheBytes=0
function postimageBytes(src:string){
  const saved=cache.get(src)
  if(saved){cache.delete(src);cache.set(src,saved);return Promise.resolve(saved)}
  const existing=pending.get(src)
  if(existing)return existing
  if(pending.size>=16)return Promise.resolve('')
  const work=readCheckedImage(src,new AbortController().signal).then(data=>{
    if(data){
      cache.set(src,data)
      cacheBytes+=data.length
      while(cacheBytes>6_000_000){
        const key=cache.keys().next().value
        if(key===undefined)break
        cacheBytes-=cache.get(key)!.length
        cache.delete(key)
      }
    }
    return data
  }).finally(()=>pending.delete(src))
  pending.set(src,work)
  return work
}

export function bindCheckedPostimages(root:HTMLElement){
  let active=true
  const entries=new Map<Element,()=>void>()
  const observer=typeof IntersectionObserver==='undefined'?null:new IntersectionObserver(events=>{
    for(const {target,isIntersecting} of events)if(isIntersecting){observer?.unobserve(target);entries.get(target)?.()}
  },{rootMargin:'120px'})
  for(const img of root.querySelectorAll<HTMLImageElement>('img[data-checked-postimage]')){
    const src=img.dataset.checkedPostimage||''
    if(!usesCheckedPostimage(src))continue
    const button=document.createElement('button')
    button.type='button'
    button.className='qj-retry-chat-image'
    button.textContent='图片加载中…'
    button.disabled=true
    img.after(button)
    const load=async()=>{
      button.disabled=true
      button.textContent='图片加载中…'
      const data=await postimageBytes(src)
      if(!active||!img.isConnected)return
      if(data){img.src=data;img.hidden=false;button.hidden=true}
      else{button.textContent='图床暂不可用 · 重试';button.disabled=false}
    }
    button.onclick=event=>{event.preventDefault();event.stopPropagation();void load()}
    entries.set(button,load)
    if(observer)observer.observe(button)
    else void load()
  }
  return ()=>{active=false;observer?.disconnect();for(const button of entries.keys())button.remove()}
}
