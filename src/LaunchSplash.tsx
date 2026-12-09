import {useEffect, useRef, useState} from 'react'
import clipMp4 from './assets/launch/code-heart.mp4'
import clipWebm from './assets/launch/code-heart.webm'
import {QijianWordmark} from './QijianWordmark'
import {pushBackHandler} from './backStack.mjs'
import './LaunchSplash.css'

const motionPreference = '(prefers-reduced-motion: reduce)'
let attemptedThisLaunch = false

/** Bundled, silent intro. Navigation owns when an intro is eligible to mount. */
export default function LaunchSplash() {
  const [phase, setPhase] = useState<'clip' | 'paper' | 'done'>(() =>
    attemptedThisLaunch || window.matchMedia(motionPreference).matches ? 'done' : 'clip',
  )

  const video = useRef<HTMLVideoElement>(null)
  const [clipUrl]=useState(()=>{
    const probe=document.createElement('video')
    return probe.canPlayType('video/mp4; codecs="avc1.4D401F"')?clipMp4:clipWebm
  })

  useEffect(() => {
    attemptedThisLaunch = true
    const motion = window.matchMedia(motionPreference)
    const respectMotion = () => { if (motion.matches) setPhase('done') }
    motion.addEventListener('change', respectMotion)
    const timeout = window.setTimeout(() => setPhase('done'), 2800)
    return () => {
      motion.removeEventListener('change', respectMotion)
      window.clearTimeout(timeout)
    }
  }, [])

  useEffect(() => {
    if (phase === 'paper') {
      const timeout = window.setTimeout(() => setPhase('done'), 390)
      return () => window.clearTimeout(timeout)
    }
    if (phase !== 'clip') return
    let active = true
    video.current?.play()?.catch(() => { if (active) setPhase('done') })
    // Leave immediately if an app link or the system sends the app to background.
    const visibility = () => { if (document.hidden) setPhase('done') }
    document.addEventListener('visibilitychange', visibility)
    return () => {
      active = false
      document.removeEventListener('visibilitychange', visibility)
    }
  }, [phase])

  useEffect(()=>{
    if(phase==='done')return
    return pushBackHandler(()=>{setPhase('done');return true})
  },[phase])

  if (phase === 'done') return null
  return <button type="button" className="qj-launch-splash" data-phase={phase}
    aria-label="跳过开屏动画" autoFocus onClick={() => setPhase('done')}
    onKeyDown={event => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setPhase('done')
      }
    }}>
    <video ref={video} aria-hidden="true" src={clipUrl} muted playsInline autoPlay preload="auto" disablePictureInPicture
      onEnded={() => setPhase(current => current === 'clip' ? 'paper' : current)}
      onError={() => setPhase('done')}/>
    <span className="qj-launch-paper" aria-hidden="true"><QijianWordmark/></span>
  </button>
}
