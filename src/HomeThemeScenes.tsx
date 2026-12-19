import {useEffect,useRef,useState,type CSSProperties} from 'react'
import {IconChevronRight} from './icons'
import './HomeThemeScenes.css'
// 226：棉花娃娃图随噗叽主题包走（claw-doll-image/claw-bonus-image 槽位），
// 主包只留抓娃娃机渲染与交互。
export type HomeSceneTheme='night-white'|'pig-claw'
export function PigFace({hooves=false}:{hooves?:boolean}){
  return <svg viewBox="0 0 80 67" fill="none" aria-hidden="true"><path d="M17 29C8 19 10 8 14 8c9 0 15 5 20 14m13 0c6-11 15-15 20-12 5 3 1 14-5 20" fill="#ffc9ae" stroke="#9b5845" strokeWidth="2"/><path d="m16 14 9 9-8 5zm47 2-8 9 8 4z" fill="#ed957e"/><path d="M9 41c0-16 13-24 31-24s31 9 31 24-13 21-31 21S9 56 9 41Z" fill="#ffceb8" stroke="#9b5845" strokeWidth="2"/><ellipse cx="40" cy="45" rx="12" ry="8" fill="#ee9587" stroke="#9b5845" strokeWidth="1.5"/><path d="M36 43v4m8-4v4" stroke="#714236" strokeWidth="2" strokeLinecap="round"/><path d="M25 35h.2M53 35h.2" stroke="#59352f" strokeWidth="4" strokeLinecap="round"/><path d="M14 44h7m38 0h7" stroke="#ed9d8e" strokeWidth="3" strokeLinecap="round"/>{hooves&&<path d="M18 66c-2-9 1-13 6-13s9 5 8 13m16 0c0-9 3-13 8-13s9 5 8 13" fill="#ffd8bd" stroke="#9b5845" strokeWidth="1.6"/>}</svg>
}

// Share the atlas across the standing and animated copies. Each viewBox
// isolates one transparent sprite without changing the authored image.
function CottonDoll({variant,dollImage,bonusImage}:{variant:number|'bonus';dollImage?:string;bonusImage?:string}){
  if(variant==='bonus')return bonusImage?<img className="qj-cotton-doll qj-guwei-doll" src={bonusImage} alt="" aria-hidden="true" draggable={false}/>:null
  if(!dollImage)return null
  const viewport=variant%2===0?'55 0 760 887':'970 0 720 887'
  return <svg className="qj-cotton-doll" viewBox={viewport} aria-hidden="true" overflow="hidden">
    <image href={dollImage} x="0" y="0" width="1774" height="887"/>
  </svg>
}
const grabTime=1350
const bonusPlayTime=1670
type ClawTarget={key:string;id?:string;name:string;variant:number|'bonus'}
export function ClawCabinet({dolls,caught,onCatch,dollImage,bonusImage}:{dolls:{id:string;name:string}[];caught:string[];onCatch:(ids:string[],bonus:boolean)=>void;dollImage?:string;bonusImage?:string}){
  const targets:ClawTarget[]=dolls.map((d,i)=>({...d,key:'assistant:'+d.id,variant:i}))
  if(targets.length)targets.splice(1,0,{key:'bonus',name:'顾惟',variant:'bonus'})
  const [target,setTarget]=useState('')
  const [playing,setPlaying]=useState<string|null>(null)
  const timer=useRef<number|undefined>(undefined)
  const selected=Math.max(0,targets.findIndex(d=>d.key===target))
  const choice=targets[selected]
  const isBonus=choice?.variant==='bonus'
  const playingBonus=playing==='bonus'
  const duration=isBonus?bonusPlayTime:grabTime
  const spot=(index:number)=>(index+.5)*100/Math.max(1,targets.length)+'%'
  const selectedPosition=spot(selected)
  useEffect(()=>()=>{window.clearTimeout(timer.current);timer.current=undefined},[])
  const grab=()=>{
    if(!choice||timer.current!==undefined)return
    setPlaying(choice.key)
    const ids=isBonus?dolls.map(d=>d.id):choice.id?[choice.id]:[]
    const settle=()=>{timer.current=undefined;onCatch(ids,isBonus);setPlaying(null)}
    if(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)settle()
    else timer.current=window.setTimeout(settle,duration)
  }
  const step=(offset:number)=>targets.length&&setTarget(targets[(selected+offset+targets.length)%targets.length].key)
  return <section className="qj-claw-cabinet qj-claw-play" aria-label="棉花娃娃机" aria-busy={Boolean(playing)}
    style={{'--claw-target':selectedPosition,'--claw-play-time':duration+'ms'} as CSSProperties}>
    <p className="qj-claw-instructions">选好棉花娃娃，再按「抓一下」</p>
    <div className="qj-claw-glass" data-grabbing={playing||undefined} data-bonus={playingBonus||undefined}>
      <div className="qj-claw-rail"/>
      <div className="qj-claw-moving" data-playing={playing?true:undefined}>
        <svg className="qj-claw-arm" viewBox="0 0 44 75" fill="none" aria-hidden="true"><path d="M22 0v34m0 10L8 51l-3 10 4 8m13-25 14 7 3 10-4 8M22 46v19" stroke="#806552" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"/><rect x="15" y="32" width="14" height="13" rx="4" fill="#f2a479" stroke="#806552" strokeWidth="1.6"/></svg>
        {playing&&<div className="qj-claw-carry"><CottonDoll variant={choice.variant} dollImage={dollImage} bonusImage={bonusImage}/></div>}
      </div>
      {playingBonus&&targets.map((item,index)=>item.variant!=='bonus'&&
        <div key={item.key} className="qj-claw-bonus-drop" style={{left:spot(index),'--bonus-slide':index<selected?'20px':'-20px'} as CSSProperties}>
          <CottonDoll variant={item.variant} dollImage={dollImage} bonusImage={bonusImage}/>
        </div>)}
      <div className="qj-claw-dolls" role="group" aria-label="选择棉花娃娃">
      {targets.map((d,index)=><button type="button" key={d.key} data-doll={d.id??'guwei-bonus'} data-bonus-doll={d.variant==='bonus'||undefined} data-being-grabbed={playing===d.key||undefined}
        aria-pressed={selected===index} aria-label={'选择'+d.name} disabled={Boolean(playing)} onClick={()=>setTarget(d.key)}>
        <span className="qj-claw-plush"><CottonDoll variant={d.variant} dollImage={dollImage} bonusImage={bonusImage}/></span><span className="qj-claw-doll-tag">{d.name}{d.variant==='bonus'?<i aria-hidden="true">✦</i>:d.id&&caught.includes(d.id)&&<i aria-hidden="true">✓</i>}</span>
      </button>)}
      </div>
    </div>
    <div className="qj-claw-console">
      <div className="qj-claw-arrows" role="group" aria-label="移动夹爪"><button type="button" data-icon-action="" aria-label="向左" disabled={Boolean(playing)||targets.length<2} onClick={()=>step(-1)}><IconChevronRight size={14} className="qj-claw-left-icon"/></button><button type="button" data-icon-action="" aria-label="向右" disabled={Boolean(playing)||targets.length<2} onClick={()=>step(1)}><IconChevronRight size={14}/></button></div>
      <button type="button" className="qj-claw-button" disabled={!choice||Boolean(playing)} onClick={grab}>{playing?'抓取中…':'抓一下'}</button>
    </div>
  </section>
}
