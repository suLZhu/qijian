import {useEffect,useId,useRef,useState} from 'react'
import {IconWarning,QjChevron} from './icons'
import './VoiceMessage.css'
import {voiceRecognitionNotice,type VoiceRecognitionFailure} from './voiceRecognitionFallback.mjs'

let activeVoice:HTMLAudioElement|null=null

/** The attachment remains a real audio element, but its WebView controls are never shown. */
type VoiceMessageProps = {src:string;transcript?:string;autoPlay?:boolean;recognitionFailure?:VoiceRecognitionFailure;onConfigureHearing?:()=>void}
export function VoiceMessage(props:VoiceMessageProps){
  return <VoicePlayer key={props.src} {...props}/>
}

function VoicePlayer({src,transcript,autoPlay,recognitionFailure,onConfigureHearing}:VoiceMessageProps){
  const audioRef=useRef<HTMLAudioElement>(null)
  const pendingRef=useRef(false)
  const attemptRef=useRef(0)
  const mounted=useRef(false)
  const [playing,setPlaying]=useState(false)
  const [seconds,setSeconds]=useState<number>()
  const [unavailable,setUnavailable]=useState(!src)
  const [failed,setFailed]=useState(false)
  const [showText,setShowText]=useState(false)
  const transcriptId=useId()
  const savedText=transcript?.trim()

  useEffect(()=>{
    mounted.current=true
    const element=audioRef.current
    if(autoPlay)void toggle()
    return ()=>{
      mounted.current=false
      pendingRef.current=false
      attemptRef.current++
      if(element&&activeVoice===element)activeVoice=null
      element?.pause()
    }
  },[])

  const updateDuration=()=>{
    const value=audioRef.current?.duration
    setSeconds(value!=null&&Number.isFinite(value)&&value>0 ? Math.ceil(value) : undefined)
  }

  async function toggle(){
    const element=audioRef.current
    if(!element||unavailable)return
    setFailed(false)
    const attempt=++attemptRef.current
    if(activeVoice===element&&(pendingRef.current||!element.paused)){
      pendingRef.current=false
      activeVoice=null
      element.pause()
      return
    }
    if(activeVoice!==element)activeVoice?.pause()
    activeVoice=element
    pendingRef.current=true
    try {
      await element.play()
    } catch(error) {
      if(attempt!==attemptRef.current)return
      if(activeVoice===element)activeVoice=null
      if(mounted.current&&!(error instanceof DOMException&&error.name==='AbortError')){
        setPlaying(false)
        if(element.error)setUnavailable(true)
        else setFailed(true)
      }
    } finally {
      if(attempt===attemptRef.current)pendingRef.current=false
    }
  }

  const label=unavailable?'语音无法播放':playing?'暂停语音消息':failed?'重试播放语音消息':'播放语音消息'
  return <span className="qj-voice-message" data-playing={playing?'true':undefined}>
    <button type="button" className="qj-voice-button" disabled={unavailable}
      aria-label={label+(seconds===undefined||unavailable?'':'，'+seconds+' 秒')}
      onClick={e=>{e.stopPropagation();void toggle()}}>
      {unavailable?<IconWarning size={14}/>:<span className="qj-voice-wave" aria-hidden="true"><i/><i/><i/><i/><i/></span>}
      <span className="qj-voice-duration" aria-hidden="true">{unavailable?'无法播放':seconds!==undefined?seconds+'″':'语音'}</span>
    </button>
    {failed&&!unavailable&&<span role="status" className="qj-voice-status">播放失败，点按重试</span>}
    {!savedText&&recognitionFailure&&voiceRecognitionNotice(recognitionFailure)&&<span className="qj-voice-status qj-voice-recognition-note">
      <span role="status">{voiceRecognitionNotice(recognitionFailure)}</span>
      {onConfigureHearing&&<button type="button" className="qj-voice-settings-link" onClick={event=>{event.stopPropagation();onConfigureHearing()}}>去听觉设置</button>}
    </span>}
    {savedText&&<button type="button" className="qj-voice-text-toggle"
      aria-expanded={showText} aria-controls={showText?transcriptId:undefined}
      onClick={event=>{event.stopPropagation();setShowText(value=>!value)}}>{showText?'收起文字':'转文字'}<QjChevron open={showText}/></button>}
    {savedText&&showText&&<span id={transcriptId} className="qj-voice-transcript">{savedText}</span>}
    {src&&<audio className="qj-voice-audio" ref={audioRef} src={src} preload="metadata" hidden aria-hidden="true"
      onLoadedMetadata={updateDuration} onDurationChange={updateDuration}
      onPlay={e=>{if(activeVoice!==e.currentTarget)e.currentTarget.pause()}}
      onPlaying={e=>{if(activeVoice===e.currentTarget)setPlaying(true);else e.currentTarget.pause()}}
      onWaiting={()=>setPlaying(false)}
      onPause={e=>{if(activeVoice===e.currentTarget&&e.currentTarget.paused&&!pendingRef.current)activeVoice=null;setPlaying(false)}}
      onEnded={e=>{if(activeVoice===e.currentTarget)activeVoice=null;setPlaying(false)}}
      onError={e=>{if(activeVoice===e.currentTarget)activeVoice=null;setPlaying(false);setUnavailable(true)}}/>}
  </span>
}
