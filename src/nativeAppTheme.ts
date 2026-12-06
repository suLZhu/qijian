import {autonomousAppLockAvailable,setNativeAppLockTheme} from './autonomousAppLock.mjs'

const keys={
  background:'bg-page',surface:'bg-surface',text:'text-primary',muted:'text-secondary',
  line:'border-color',accent:'accent-color',danger:'danger',
} as const
type Palette=Record<keyof typeof keys,string>&{motif:boolean;motifOpacity?:number;panel?:string;scrim?:string}
let lastTheme=''
let writing=Promise.resolve()

/** Resolve even aliased or translucent CSS colors on the actual theme surface.
 * Use only rasterized colors and a local motif flag, never CSS or URLs on the native bridge. */
export function syncNativeAppTheme(root:HTMLElement,defaultMotif:boolean){
  if(!autonomousAppLockAvailable())return
  const style=getComputedStyle(root)
  const canvas=document.createElement('canvas')
  canvas.width=canvas.height=1
  const ctx=canvas.getContext('2d',{willReadFrequently:true})
  if(!ctx)return
  const parse=(token:string,underlay?:string)=>{
    const css=style.getPropertyValue('--'+token).trim()
    if(!css||!CSS.supports('color',css))return underlay
    ctx.clearRect(0,0,1,1)
    if(underlay){ctx.fillStyle=underlay;ctx.fillRect(0,0,1,1)}
    ctx.fillStyle=css;ctx.fillRect(0,0,1,1)
    const [r,g,b,a]=ctx.getImageData(0,0,1,1).data
    return '#'+(underlay?[r,g,b]:[r,g,b,a]).map(x=>x.toString(16).padStart(2,'0')).join('')
  }
  const ground=parse(keys.background,'#f7f3ec')!
  const native=style.getPropertyValue('--relief-native').trim()
  const image=style.getPropertyValue('--relief-image').trim()
  const opacity=style.getPropertyValue('--relief-opacity').trim()
  const motifOpacity=opacity?Math.max(0,Math.min(1,Number(opacity))):.66
  const motif=motifOpacity>0&&(native==='1'||(native!=='0'&&(image?image!=='none':defaultMotif)))
  const panelBase=parse(keys.surface,ground)
  const panel=parse('qj-panel-bg',panelBase)
  const scrim=parse('scrim')
  const palette={...Object.fromEntries(Object.entries(keys).map(([key,token])=>[key,parse(token,ground)])),motif,motifOpacity,panel,scrim} as Palette
  const serialized=JSON.stringify(palette)
  if(serialized===lastTheme)return
  lastTheme=serialized
  writing=writing.then(async()=>{
    if(lastTheme!==serialized)return
    if(await setNativeAppLockTheme(palette))return
    // A Web-only update can still be running in either older Android shell.
    if(lastTheme!==serialized)return
    const {panel: _panel,scrim: _scrim,...previousPalette}=palette
    if(await setNativeAppLockTheme(previousPalette))return
    if(lastTheme!==serialized)return
    const {motifOpacity: _,...olderPalette}=previousPalette
    if(!await setNativeAppLockTheme(olderPalette)&&lastTheme===serialized)lastTheme=''
  })
}
