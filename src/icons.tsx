// Shared silhouettes for every theme. Theme-pack glyphs bypass the default treatment.
import { createContext, useContext, useEffect, useLayoutEffect, useReducer, useRef, useSyncExternalStore, type CSSProperties, type ReactElement } from 'react'
import { getThemeIcons, subscribeThemeIcons } from './themeIconStore.mjs'
import { SHARED_ICON_ALIASES, isEmbeddedIcon, isReadyThemeIcon, markThemeIconFailed, prepareThemeIcon, supportsIconMasks, themeIconCandidate } from './themeIconAssets.mjs'
import './IconGlyph.css'
export type IconProps = { size?: number; className?: string }
export type IconComponent = (props: IconProps) => ReactElement
export const AssistantIconsContext = createContext<Record<string,string>|undefined>(undefined)
function IconImage({name,size=20,className}:{name:string}&IconProps){
  const icons = useSyncExternalStore(subscribeThemeIcons, getThemeIcons, getThemeIcons)
  const scoped = useContext(AssistantIconsContext)
  const alias=SHARED_ICON_ALIASES[name]
  const [scopeName,scopeAlias,globalName,globalAlias]=[scoped?.[name],scoped?.[alias],icons[name],icons[alias]].map(themeIconCandidate)
  const candidates=[scopeName,scopeAlias,globalName,globalAlias]
  const [,refresh]=useReducer(n=>n+1,0)
  useEffect(()=>{
    let mounted=true
    for(const value of new Set([scopeName,scopeAlias,globalName,globalAlias])){
      if(value&&isEmbeddedIcon(value)&&!isReadyThemeIcon(value))
        void prepareThemeIcon(value).then(ready=>{if(ready&&mounted)refresh()})
    }
    return ()=>{mounted=false}
  },[scopeName,scopeAlias,globalName,globalAlias])
  const themed=candidates.find((value):value is string=>!!value&&(!isEmbeddedIcon(value)||isReadyThemeIcon(value)))
  const bitmapFallback=useRef<HTMLImageElement>(null)
  useLayoutEffect(()=>{
    const glyph=bitmapFallback.current
    if(!glyph)return
    // Very old WebViews render the stock PNG without a mask. Choose the ink
    // that contrasts with the actual surface, including a scoped dark theme.
    for(let node=glyph.parentElement;node;node=node.parentElement){
      const match=getComputedStyle(node).backgroundColor.match(/^rgba?\(([^)]+)\)/)
      if(!match)continue
      const [r,g,b,a=1]=match[1].split(',').map(Number)
      if(a<.5)continue
      glyph.style.filter=(.2126*r+.7152*g+.0722*b)<125?'invert(1)':'none'
      return
    }
    glyph.style.removeProperty('filter')
  })
  const baseClass='ui-icon-image'+(className?' '+className:'')
  const frame={width:size,height:size,minWidth:size,maxWidth:size,flex:'0 0 '+size+'px'}
  if(themed&&!isEmbeddedIcon(themed))return <span className={baseClass+' ui-icon-text'} style={{...frame,fontSize:size}} aria-hidden="true">{themed}</span>
  if(themed)return <img onError={()=>{markThemeIconFailed(themed);refresh()}} className={baseClass+' ui-icon-bitmap'} src={themed} width={size} height={size}
    style={frame} alt="" aria-hidden="true" draggable={false}/>
  if(!supportsIconMasks())return <img ref={bitmapFallback} className={baseClass+' ui-icon-native-fallback'} data-icon={name}
    src={import.meta.env.BASE_URL+'ui-icons/'+name+'.png'} width={size} height={size} style={frame} alt="" aria-hidden="true" draggable={false}/>
  const mask = `url("${import.meta.env.BASE_URL}ui-icons/${name}.png")`
  return <span className={baseClass+' ui-icon-default'} data-icon={name} style={{...frame,backgroundColor:'var(--theme-icon-color, currentColor)',maskImage:`var(--qj-flower-icon, ${mask})`,WebkitMaskImage:`var(--qj-flower-icon, ${mask})`,maskMode:'alpha',maskSize:'contain',WebkitMaskSize:'contain',maskRepeat:'no-repeat',WebkitMaskRepeat:'no-repeat',maskPosition:'center',WebkitMaskPosition:'center'} as CSSProperties} aria-hidden="true"/>
}
export const IconHome: IconComponent = props => <IconImage name="home" {...props}/>
export const IconChat: IconComponent = props => <IconImage name="chat" {...props}/>
export const IconUser: IconComponent = props => <IconImage name="user" {...props}/>
export const IconSettings: IconComponent = props => <IconImage name="settings" {...props}/>
export const IconGear: IconComponent = props => <IconImage name="gear" {...props}/>
export const IconClock: IconComponent = props => <IconImage name="clock" {...props}/>
export const IconMemory: IconComponent = props => <IconImage name="memory" {...props}/>
export const IconGrid: IconComponent = props => <IconImage name="grid" {...props}/>
export const IconCalendar: IconComponent = props => <IconImage name="calendar" {...props}/>
export const IconCoffee: IconComponent = props => <IconImage name="coffee" {...props}/>
export const IconPhoto: IconComponent = props => <IconImage name="photo" {...props}/>
export const IconMusic: IconComponent = props => <IconImage name="music" {...props}/>
export const IconLedger: IconComponent = props => <IconImage name="ledger" {...props}/>
export const IconBook: IconComponent = props => <IconImage name="book" {...props}/>
export const IconPlus: IconComponent = props => <IconImage name="plus" {...props}/>
export const IconSun: IconComponent = props => <IconImage name="sun" {...props}/>
export const IconHeart: IconComponent = props => <IconImage name="heart" {...props}/>
export const IconStar: IconComponent = props => <IconImage name="star" {...props}/>
export const IconFlower: IconComponent = props => <IconImage name="flower" {...props}/>
export const IconList: IconComponent = props => <IconImage name="list" {...props}/>
export const IconPalette: IconComponent = props => <IconImage name="palette" {...props}/>
export const IconPlug: IconComponent = props => <IconImage name="plug" {...props}/>
export const IconChart: IconComponent = props => <IconImage name="chart" {...props}/>
export const IconSparkles: IconComponent = props => <IconImage name="sparkles" {...props}/>
export const IconFolder: IconComponent = props => <IconImage name="folder" {...props}/>
export const IconShield: IconComponent = props => <IconImage name="shield" {...props}/>
export const IconInfo: IconComponent = props => <IconImage name="info" {...props}/>
export const IconBack: IconComponent = props => <IconImage name="back" {...props}/>
export const IconChevronRight: IconComponent = props => <IconImage name="chevron-right" {...props}/>
/**
 * 212 折叠行唯一箭头：15px 线性 SVG（真 <svg> 直子，base-layout 的
 * summary:not(:has(>svg))::after 伪箭头因此不再叠加）。
 * 默认下向；按钮型折叠传 open 时内联旋转 180°，details 型由 CSS 路
 * 以 `details[open]>summary>.qj-chevron{transform:rotate(180deg)}` 接管。
 * leading=true 时箭头在文字左侧，间距改到右侧；两者间距都 ≥6px。
 */
export function QjChevron({open,leading,className}:{open?:boolean;leading?:boolean;className?:string}){
  return <svg className={'qj-chevron'+(leading?' qj-chevron--leading':'')+(open?' is-open':'')+(className?' '+className:'')}
    data-open={open||undefined} width={15} height={15} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" strokeLinejoin="round"
    aria-hidden="true" focusable="false"
    style={{flex:'0 0 15px',...(leading?{marginInlineEnd:6}:{marginInlineStart:6}),
      transition:'transform .16s ease',transform:open?'rotate(180deg)':undefined}}>
    <path d="m5 9 7 7 7-7"/>
  </svg>
}
/** 212 新建类按钮的 + 号：currentColor 线性 SVG，继承按钮文字色，不吃主题图标色变量。 */
export function QjPlusIcon({size=16,className}:{size?:number;className?:string}){
  return <svg className={'qj-plus-icon'+(className?' '+className:'')} width={size} height={size}
    viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
    strokeLinecap="round" aria-hidden="true" focusable="false"
    style={{flex:'0 0 '+size+'px',color:'inherit'}}>
    <path d="M12 5v14M5 12h14"/>
  </svg>
}
export const IconChevronDown: IconComponent = props => <IconImage name="chevron-down" {...props}/>
export const IconChevronUp: IconComponent = props => <IconImage name="chevron-up" {...props}/>
export const IconClose: IconComponent = props => <IconImage name="close" {...props}/>
export const IconEdit: IconComponent = props => <IconImage name="edit" {...props}/>
export const IconTrash: IconComponent = props => <IconImage name="trash" {...props}/>
export const IconEye: IconComponent = props => <IconImage name="eye" {...props}/>
export const IconEyeOff: IconComponent = props => <IconImage name="eye-off" {...props}/>
export const IconArrowUp: IconComponent = props => <IconImage name="arrow-up" {...props}/>
export const IconArrowDown: IconComponent = props => <IconImage name="arrow-down" {...props}/>
export const IconSwitch: IconComponent = props => <IconImage name="switch" {...props}/>
export const IconShare: IconComponent = props => <IconImage name="share" {...props}/>
export const IconTest: IconComponent = props => <IconImage name="test" {...props}/>
export const IconSearch: IconComponent = props => <IconImage name="search" {...props}/>
export const IconMinus: IconComponent = props => <IconImage name="minus" {...props}/>
export const IconFile: IconComponent = props => <IconImage name="file" {...props}/>
export const IconWarning: IconComponent = props => <IconImage name="warning" {...props}/>
export const IconMail: IconComponent = props => <IconImage name="mail" {...props}/>
export const IconLock: IconComponent = props => <IconImage name="lock" {...props}/>
export const IconCheck: IconComponent = props => <IconImage name="check" {...props}/>
export const IconMore: IconComponent = props => <IconImage name="more" {...props}/>
export const IconCamera: IconComponent = props => <IconImage name="camera" {...props}/>
export const IconVideo: IconComponent = props => <IconImage name="video" {...props}/>
export const IconCopy: IconComponent = props => <IconImage name="copy" {...props}/>
export const IconRefresh: IconComponent = props => <IconImage name="refresh" {...props}/>
export const IconEmoji: IconComponent = props => <IconImage name="emoji" {...props}/>
export const IconMenu: IconComponent = props => <IconImage name="menu" {...props}/>
export const IconMic: IconComponent = props => <IconImage name="mic" {...props}/>
export const IconStop: IconComponent = props => <IconImage name="stop" {...props}/>
export const IconSend: IconComponent = props => <IconImage name="send" {...props}/>

export const IconPhone: IconComponent = props => <IconImage name="phone" {...props}/>
export const IconTranslate: IconComponent = props => <IconImage name="translate" {...props}/>
export const IconGamepad: IconComponent = props => <IconImage name="gamepad" {...props}/>
export const IconDatabase: IconComponent = props => <IconImage name="database" {...props}/>
export const IconSmartphone: IconComponent = props => <IconImage name="smartphone" {...props}/>
export const IconMoon: IconComponent = props => <IconImage name="moon" {...props}/>
export const IconActivity: IconComponent = props => <IconImage name="activity" {...props}/>
export const IconCheckCheck: IconComponent = props => <IconImage name="check-check" {...props}/>

export const IconPin: IconComponent = props => <IconImage name="pin" {...props}/>
export const IconPinOff: IconComponent = props => <IconImage name="pin-off" {...props}/>
export const IconArchive: IconComponent = props => <IconImage name="archive" {...props}/>
export const IconVolume: IconComponent = props => <IconImage name="volume" {...props}/>
export const IconArrowBottom: IconComponent = props => <IconImage name="arrow-bottom" {...props}/>
export const IconExpand: IconComponent = props => <IconImage name="expand" {...props}/>

export const IconCircleChat: IconComponent = props => <IconImage name="circle-chat" {...props}/>
export const IconMoments: IconComponent = props => <IconImage name="moments" {...props}/>

export const IconWorkflow: IconComponent = props => <IconImage name="workflow" {...props}/>

export const IconMoodQuiet: IconComponent = props => <IconImage name="mood-quiet" {...props}/>
export const IconMoodBright: IconComponent = props => <IconImage name="mood-bright" {...props}/>
export const IconMoodWarm: IconComponent = props => <IconImage name="mood-warm" {...props}/>
export const IconMoodSly: IconComponent = props => <IconImage name="mood-sly" {...props}/>
export const IconMoodTucked: IconComponent = props => <IconImage name="mood-tucked" {...props}/>
export const IconMoodTired: IconComponent = props => <IconImage name="mood-tired" {...props}/>
export const IconMoodSharp: IconComponent = props => <IconImage name="mood-sharp" {...props}/>
export const IconMoodThinking: IconComponent = props => <IconImage name="mood-thinking" {...props}/>
