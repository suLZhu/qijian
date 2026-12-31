import {memo,useId,useLayoutEffect,useRef,useState} from 'react'
import {corridorSceneFor} from './memoryCorridor.mjs'
import springArt from './assets/memory-road/spring.webp'
import summerArt from './assets/memory-road/summer.webp'
import autumnArt from './assets/memory-road/autumn.webp'
import winterArt from './assets/memory-road/winter.webp'
type Scene=ReturnType<typeof corridorSceneFor>
const ART={spring:springArt,summer:summerArt,autumn:autumnArt,winter:winterArt}
export const ROAD_TRAVEL_MS=650
// All four plates share this road coordinate system. The landscape, path and
// movable car are cropped together by the SVG viewport, including on tall screens.
const ROAD='M 277 632 C 280 585 232 558 190 528 C 143 491 159 472 218 447 S 329 414 309 395 S 151 360 196 344 Q 220 333 255 329'
function startOnRoad(line:SVGPathElement,length:number,maxCarY?:number){
 let start=.04
 if(maxCarY!==undefined)while(start<.80&&line.getPointAtLength(length*start).y>maxCarY)start+=.015
 return start
}
// Grass shoulders measured in the shared illustrated plate coordinate system.
 // The stake sits outside the asphalt; the board itself may overhang slightly.
const ROAD_EDGES=[[330,220,252],[350,168,220],[375,225,300],[400,275,359],[425,215,350],[450,120,302],[475,79,250],[500,68,240],[528,94,296],[560,120,365],[600,150,408],[632,151,425]]
function roadEdge(y:number,side:1|-1){
 const col=side===1?2:1
 for(let i=1;i<ROAD_EDGES.length;i++){
   const a=ROAD_EDGES[i-1],b=ROAD_EDGES[i]
   if(y<=b[0])return a[col]+(b[col]-a[col])*Math.max(0,(y-a[0])/(b[0]-a[0]))
 }
 return ROAD_EDGES.at(-1)![col]
}
type Station={key:string;label:string;count:number}
type Pin={index:number;x:number;y:number;scale:number;side:1|-1}
export const MemoryRoadArt=memo(function MemoryRoadArt({scene,progress,maxCarY,stations,selected,onStation}:{scene:Scene;progress:number;maxCarY?:number;stations:Station[];selected:number;onStation:(index:number)=>void}){
 const uid=useId().replace(/[^a-zA-Z0-9_-]/g,'')
 const path=useRef<SVGPathElement>(null),car=useRef<SVGGElement>(null),last=useRef<number|null>(null)
 const {season,night}=scene
 const svg=useRef<SVGSVGElement>(null)
 const [pins,setPins]=useState<Pin[]>([])
 useLayoutEffect(()=>{
   const line=path.current,vehicle=car.current
   if(!line||!vehicle)return
   const length=line.getTotalLength(),goal=Math.max(0,Math.min(1,progress))
   const visibleStart=startOnRoad(line,length,maxCarY)
   const paint=(value:number)=>{
     const distance=length*(visibleStart+value*(.90-visibleStart))
     const p=line.getPointAtLength(distance),q=line.getPointAtLength(Math.min(length,distance+2))
     const angle=Math.atan2(q.x-p.x,-(q.y-p.y))*180/Math.PI
     vehicle.style.transform=`translate(${p.x}px,${p.y}px) rotate(${angle}deg) scale(${1.02-.42*value})`
     last.current=value
   }
   const from=last.current
   if(document.hidden||from===null||from===goal||window.matchMedia('(prefers-reduced-motion: reduce)').matches){paint(goal);return}
   let frame=0
   const start=performance.now()
   const animate=(t:number)=>{
     const fraction=Math.min(1,(t-start)/ROAD_TRAVEL_MS),eased=fraction*fraction*(3-2*fraction)
     paint(from+(goal-from)*eased)
     if(fraction<1)frame=requestAnimationFrame(animate)
   }
   frame=requestAnimationFrame(animate)
   const stop=()=>{if(document.hidden){cancelAnimationFrame(frame);paint(goal)}}
   document.addEventListener('visibilitychange',stop)
   return()=>{cancelAnimationFrame(frame);document.removeEventListener('visibilitychange',stop)}
 },[progress,maxCarY])
 // Only the active sign and at most two physically separated neighbors exist
 // in the DOM. Their placement shares the car's road geometry, not a second track.
 useLayoutEffect(()=>{
   const line=path.current,root=svg.current
   if(!line||!root)return
   const place=()=>{
     const length=line.getTotalLength(),start=startOnRoad(line,length,maxCarY)
     const rect=root.getBoundingClientRect(),fit=Math.max(rect.width/470,rect.height/836)
     if(!fit)return
     const left=(470-rect.width/fit)/2,right=470-left,top=(836-rect.height/fit)/2,bottom=836-top
     const accepted:Pin[]=[]
     const indices=[selected,...stations.map((_,n)=>n).filter(n=>n!==selected).sort((a,b)=>Math.abs(a-selected)-Math.abs(b-selected))]
     for(const index of indices){
       if(!stations[index])continue
       const value=stations.length>1?index/(stations.length-1):0
       const p=line.getPointAtLength(length*(start+value*(.90-start)))
       const scale=Math.max(.75,1.02-.42*value)
       // Keep the wood on the grass and stay clear of the edge on narrow crops.
       const half=34*scale
       const preferred=p.x<252?1:-1
       for(const side of [preferred,-preferred] as (1|-1)[]){
         const x=roadEdge(p.y,side)+side*(17*scale+4),y=p.y-2
         if(x-half<left+4||x+half>right-4||y-59*scale<top+4||y>bottom-8)continue
         if(accepted.some(pin=>Math.abs(pin.x-x)<(pin.scale+scale)*36&&Math.abs(pin.y-y)<(pin.scale+scale)*35))continue
         // Avoid a pile of labels beside the moving car, even with 31 dates.
         if(index!==selected&&accepted.some(pin=>Math.abs(pin.y-y)<20&&Math.abs(pin.x-x)<105))continue
         accepted.push({index,x,y,scale,side});break
       }
       // Very tall/narrow crops may hide both grass shoulders at a bend.
       // Keep the active date reachable by pinning it just inside the nearest
       // visible edge (rather than dropping the date's only entry point).
       if(index===selected&&!accepted.length){
         const y=Math.max(top+59*scale+4,Math.min(bottom-8,p.y-2))
         const options=([1,-1] as const).map(side=>{
           const desired=roadEdge(p.y,side)+side*(17*scale+4)
           const x=Math.max(left+half+4,Math.min(right-half-4,desired))
           return {index,x,y,scale,side,shift:Math.abs(x-desired)}
         }).sort((a,b)=>a.shift-b.shift)
         accepted.push(options[0])
       }
       if(accepted.length>=3)break
     }
     setPins(accepted)
   }
   place()
   const observer=new ResizeObserver(place);observer.observe(root)
   return()=>observer.disconnect()
 },[stations,selected,maxCarY])
 return <svg ref={svg} className="memory-road-art" viewBox="0 0 470 836" preserveAspectRatio="xMidYMid slice">
  <defs>
   <linearGradient id={uid+'wood'} x1="0" y1="0" x2="0" y2="1"><stop stopColor="#f8e3b7"/><stop offset="1" stopColor="#dcb981"/></linearGradient>
   <linearGradient id={uid+'carpaint'} x1="0" y1="0" x2="1" y2="1"><stop stopColor="#eee2f5"/><stop offset=".42" stopColor="#c3addb"/><stop offset="1" stopColor="#8f7dae"/></linearGradient>
   <linearGradient id={uid+'carwindow'} x2="0" y2="1"><stop stopColor="#e4eee9"/><stop offset="1" stopColor="#879da7"/></linearGradient>
   <radialGradient id={uid+'glow'}><stop stopColor="#ffeab1" stopOpacity=".85"/><stop offset=".3" stopColor="#f8d394" stopOpacity=".28"/><stop offset="1" stopColor="#ffd78a" stopOpacity="0"/></radialGradient>
   <linearGradient id={uid+'lights'} x1="0" y1="1" x2="0" y2="0"><stop stopColor="#fff0b4" stopOpacity=".6"/><stop offset="1" stopColor="#fff1b8" stopOpacity="0"/></linearGradient>
   <linearGradient id={uid+'night'} x2="0" y2="1"><stop stopColor="#182f51" stopOpacity=".8"/><stop offset=".57" stopColor="#243950" stopOpacity=".63"/><stop offset="1" stopColor="#273b50" stopOpacity=".66"/></linearGradient>
   <filter id={uid+'shadow'} x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="2.5"/></filter>
  </defs>
  <rect width="470" height="836" fill={night?'#364c63':'#c9d8ba'}/>
  <image href={ART[season]} width="470" height="836"/>
  {night?<g>
   <rect width="470" height="836" fill={`url(#${uid}night)`}/>
   <circle cx="336" cy="131" r="25" fill={`url(#${uid}glow)`}/><circle cx="336" cy="131" r="13" fill="#fff0cd"/>
   {[[175,81],[254,124],[401,91],[286,66],[217,155],[368,173]].map(([x,y],i)=><circle key={i} cx={x} cy={y} r={i%2?1:1.7} fill="#ffedc7" opacity=".85"/>)}
   {[[57,474],[383,366],[388,287]].map(([x,y],i)=><g key={i}><circle cx={x} cy={y} r={i===2?24:35} fill={`url(#${uid}glow)`}/><circle cx={x} cy={y} r={i===2?2.4:4} fill="#f9df9e"/></g>)}
  </g>:<g><circle cx="330" cy="131" r="25" fill="#f5d486" opacity=".13"/><circle cx="330" cy="131" r="18" fill="#f7d88e" opacity=".85"/><circle cx="330" cy="131" r="15" fill="#ffe8ad" opacity=".3"/></g>}
  <path ref={path} d={ROAD} fill="none" stroke="none"/>
  <g ref={car} className="memory-road-car">
   {night&&<g fill={`url(#${uid}lights)`}><path d="M-12-15L-4-15L2-65H-28Z"/><path d="M4-15L12-15L28-65H-2Z"/></g>}
   <ellipse cy="8" rx="19" ry="27" fill="#4e493e" opacity=".34" filter={`url(#${uid}shadow)`}/>
   <g fill="#514c54"><rect x="-18" y="-12" width="7" height="12" rx="3"/><rect x="11" y="-12" width="7" height="12" rx="3"/><rect x="-18" y="12" width="7" height="12" rx="3"/><rect x="11" y="12" width="7" height="12" rx="3"/></g>
   <rect x="-15" y="-23" width="30" height="49" rx="10" fill={`url(#${uid}carpaint)`} stroke="#84788f" strokeWidth=".8"/>
   <path d="M-11-15Q0-20 11-15L8-4H-8Z" fill={`url(#${uid}carwindow)`} stroke="#9198a1" strokeWidth=".7"/>
   <rect x="-10" y="-1" width="20" height="14" rx="6" fill="#ded0ed" opacity=".8"/>
   <path d="M-9 16H9L11 20H-11Z" fill="#788b99"/>
   <path d="M-11 23H-5M5 23H11" stroke={night?'#ffc3a2':'#bc777f'} strokeWidth="2.4" strokeLinecap="round"/>
   <path d="M-11-21H-6M6-21H11" stroke="#fff3bc" strokeWidth="2.5" strokeLinecap="round"/>
   <rect x="-4" y="22" width="8" height="3" rx="1" fill="#f5f0e5"/>
  </g>
  {pins.map(pin=>{
    const station=stations[pin.index]
    if(!station)return null
    const focused=pin.index===selected,arrow=pin.side===1?1:-1
    return <g key={station.key} className="memory-road-sign" role="button" tabIndex={0} aria-current={focused?'location':undefined}
      aria-label={station.label+'，'+station.count+'条回忆'} data-day={station.key} data-station-index={pin.index}
      transform={`translate(${pin.x} ${pin.y}) scale(${pin.scale})`}
      onClick={event=>{event.stopPropagation();onStation(pin.index)}}
      onKeyDown={event=>{if(event.key==='Enter'||event.key===' '){event.preventDefault();event.stopPropagation();onStation(pin.index)}}}>
      <title>{station.label} · {station.count}条回忆</title>
      <rect className="memory-road-sign-hit" x="-40" y="-64" width="80" height="70" rx="3" fill="transparent"/>
      <g pointerEvents="none">
        <ellipse cy="1" rx="11" ry="3" fill="#4d4031" opacity=".28"/>
        <path d="M-2-27L2-27L3 0L-3 0Z" fill={night?'#987650':'#aa8658'} stroke="#765a3c" strokeWidth=".5"/>
        <path d={arrow===1?'M-29-56Q-32-56-32-53V-27Q-32-24-29-24H20L32-40L20-56Z':'M29-56Q32-56 32-53V-27Q32-24 29-24H-20L-32-40L-20-56Z'} fill={night?'#e8d3a6':`url(#${uid}wood)`} stroke={focused?'#98704c':'#aa8961'} strokeWidth={focused?1.2:.8}/>
        <path d="M-25-53Q-10-55 7-53M-25-26Q-9-28 13-26" stroke="#ba966d" strokeWidth=".6" fill="none" opacity=".65"/>
        <text x={-arrow*2} y="-43" textAnchor="middle" fontFamily='"Qijian Scroll Kai", KaiTi, serif' fontSize="12.5" fontWeight="600" fill="#533c26">{station.label}</text>
        <text x={-arrow*2} y="-30.5" textAnchor="middle" fontFamily='"Qijian Scroll Kai", KaiTi, serif' fontSize={station.count>=100?8.5:10} fill="#795e3c">{station.count}条回忆</text>
        {focused&&<circle cx={arrow*25} cy="-40" r="1.8" fill="#a87352"/>}
      </g>
    </g>
  })}
 </svg>
})
