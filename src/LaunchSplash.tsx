import {useEffect, useState} from 'react'
import magnolia from './assets/launch-magnolia.svg?no-inline'
import './LaunchSplash.css'

const motionQuery='(prefers-reduced-motion: reduce)'
let alreadyShown=false

export default function LaunchSplash({eligible}:{eligible:boolean}){
  const [visible,setVisible]=useState(()=>eligible&&!alreadyShown&&!document.hidden&&!window.matchMedia(motionQuery).matches)
  const [ready,setReady]=useState(false)
  useEffect(()=>{
    alreadyShown=true
    if(!visible)return
    const motion=window.matchMedia(motionQuery)
    const finish=()=>setVisible(false)
    const onVisibility=()=>{if(document.hidden)finish()}
    const onMotion=()=>{if(motion.matches)finish()}
    // Leave the home screen available even if loading or animationend fails.
    const timeout=window.setTimeout(finish,2200)
    window.addEventListener('pointerdown',finish,{capture:true,once:true})
    window.addEventListener('keydown',finish,{capture:true,once:true})
    document.addEventListener('visibilitychange',onVisibility)
    motion.addEventListener('change',onMotion)
    return ()=>{
      window.clearTimeout(timeout)
      window.removeEventListener('pointerdown',finish,true)
      window.removeEventListener('keydown',finish,true)
      document.removeEventListener('visibilitychange',onVisibility)
      motion.removeEventListener('change',onMotion)
    }
  },[visible])
  useEffect(()=>{if(!eligible)setVisible(false)},[eligible])
  if(!visible||!eligible)return null
  return <div className={'qj-launch-splash'+(ready?' is-ready':'')} aria-hidden="true" onAnimationEnd={event=>{if(event.target===event.currentTarget)setVisible(false)}}>
    <img src={magnolia} alt="" className="qj-magnolia-opening" draggable={false} onLoad={()=>setReady(true)} onError={()=>setVisible(false)}/>
  </div>
}
