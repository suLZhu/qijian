// Theme packs are data: only compact text glyphs or embedded image data may
// override an icon. Keep full grapheme clusters (including joined emoji).
const embedded = /^data:image\/[a-z0-9.+-]+(?:;[^,]*)?,/i
const graphemes=typeof Intl.Segmenter==='function'?new Intl.Segmenter():null
const blank = /^[\p{White_Space}\p{Cc}\p{Cf}\p{M}\u115f\u1160\u2800\u3164\uffa0]+$/u
export const isEmbeddedIcon = value => typeof value==='string'&&embedded.test(value)
export const SHARED_ICON_ALIASES=Object.freeze({book:'world',plug:'mcp',user:'assistant',grid:'models',palette:'appearance',folder:'workspace',shield:'system',sparkles:'skill',gear:'settings'})

export function themeIconCandidate(value){
  if(typeof value!=='string')return undefined
  const glyph=value.trim()
  if(!glyph||blank.test(glyph))return undefined
  if(isEmbeddedIcon(glyph))return glyph.length<400000?glyph:undefined
  // Do not turn an unsupported/broken image URL into four visible letters.
  if(/^(?:data|blob|https?|file):|^\//i.test(glyph))return undefined
  const short=Array.from(glyph.slice(0,128)).slice(0,64).join('')
  return graphemes?Array.from(graphemes.segment(short),item=>item.segment).slice(0,4).join(''):short
}

const checked=new Map()
const CACHE_MAX=128
export function isReadyThemeIcon(value){return checked.get(value)?.ready===true}
export function markThemeIconFailed(value){
  const item=checked.get(value)
  if(item){item.ready=false;item.promise=Promise.resolve(false)}
}
export function prepareThemeIcon(value){
  if(!isEmbeddedIcon(value)||typeof Image==='undefined'||!globalThis.document)return Promise.resolve(false)
  const existing=checked.get(value)
  if(existing){checked.delete(value);checked.set(value,existing);return existing.promise}
  const item={ready:false,promise:null}
  item.promise=new Promise(resolve=>{
    const image=new Image()
    const finish=ready=>{clearTimeout(timer);image.onload=image.onerror=null;item.ready=ready;resolve(ready)}
    const timer=setTimeout(()=>finish(false),4000)
    image.onload=()=>{
      try{
        const w=image.naturalWidth,h=image.naturalHeight
        if(!w||!h||w>2048||h>2048){finish(false);return}
        const max=32, ratio=Math.min(max/w,max/h)
        const sw=Math.max(1,Math.round(w*ratio)),sh=Math.max(1,Math.round(h*ratio))
        const canvas=document.createElement('canvas')
        canvas.width=sw;canvas.height=sh
        const ctx=canvas.getContext('2d')
        if(!ctx){finish(false);return}
        ctx.drawImage(image,0,0,sw,sh)
        const rgba=ctx.getImageData(0,0,sw,sh).data
        let visible=0
        for(let i=3;i<rgba.length;i+=4)if(rgba[i]>=40)visible++
        finish(visible>=Math.max(3,Math.ceil(sw*sh*.009)))
      }catch{finish(false)}
    }
    image.onerror=()=>finish(false)
    image.src=value
  })
  checked.set(value,item)
  if(checked.size>CACHE_MAX)checked.delete(checked.keys().next().value)
  return item.promise
}

export function supportsIconMasks(c=globalThis.CSS){
  return !c||c.supports('mask-image','url("icon.png")')||c.supports('-webkit-mask-image','url("icon.png")')
}
