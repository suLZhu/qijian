import {useEffect,useId,useRef,useState,type CSSProperties} from 'react'
import {IconWarning,IconTranslate} from './icons'
import './VoiceMessage.css'
import {voiceRecognitionNotice,type VoiceRecognitionFailure} from './voiceRecognitionFallback.mjs'

let activeVoice:HTMLAudioElement|null=null
const PAPER_WAVE=[5,11,17,9,22,13,7,18,25,12,20,10,15,8,5]

/** The attachment remains a real audio element, but its WebView controls are never shown. */
type VoiceMessageProps = {src:string;transcript?:string;observation?:string;analysisFailure?:true;transcriptAfter?:boolean;autoPlay?:boolean;recognitionFailure?:VoiceRecognitionFailure;onConfigureHearing?:()=>void}
export function VoiceMessage(props:VoiceMessageProps){
  return <VoicePlayer key={props.src} {...props}/>
}

function VoicePlayer({src,transcript,observation,analysisFailure,transcriptAfter,autoPlay,recognitionFailure,onConfigureHearing}:VoiceMessageProps){
  const audioRef=useRef<HTMLAudioElement>(null)
  const pendingRef=useRef(false)
  const attemptRef=useRef(0)
  const mounted=useRef(false)
  const [playing,setPlaying]=useState(false)
  const [seconds,setSeconds]=useState<number>()
  const [progress,setProgress]=useState(0)
  const [unavailable,setUnavailable]=useState(!src)
  const [failed,setFailed]=useState(false)
  const [showText,setShowText]=useState(false)
  const transcriptId=useId()
  const heard=observation?.trim()
  const savedText=[transcript?.trim(),heard&&('独立听觉模型观察（非转写）\n'+heard)].filter(Boolean).join('\n\n')
  const toggleLabel=showText?'收起文字':heard?'听觉观察':'转文字'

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

  const updateProgress=()=>{
    const element=audioRef.current
    if(element&&Number.isFinite(element.duration)&&element.duration>0)setProgress(Math.min(1,Math.max(0,element.currentTime/element.duration)))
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
    if(element.ended){element.currentTime=0;setProgress(0)}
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
  const transcriptToggle=savedText?<button type="button" className="qj-voice-text-toggle" data-icon-action=""
      aria-label={toggleLabel} title={toggleLabel}
      aria-expanded={showText} aria-controls={showText?transcriptId:undefined}
      onClick={event=>{event.stopPropagation();setShowText(value=>!value)}}><IconTranslate size={17}/></button>:null
  return <span className="qj-voice-message" data-playing={playing?'true':undefined}>
    <span className="qj-voice-row">
    {!transcriptAfter&&transcriptToggle}
    <button type="button" className="qj-voice-button" disabled={unavailable}
      aria-label={label+(seconds===undefined||unavailable?'':'，'+seconds+' 秒')}
      onClick={e=>{e.stopPropagation();void toggle()}}>
      {unavailable?<IconWarning size={14}/>:<>
        <span className="qj-voice-play-mark" aria-hidden="true"><i/></span>
        <span className="qj-voice-track" style={{'--voice-progress':progress} as CSSProperties} aria-hidden="true">
          <span className="qj-voice-wave">{PAPER_WAVE.map((height,index)=><i key={index} data-heard={progress>index/PAPER_WAVE.length||undefined} style={{'--voice-stroke':height+'px','--voice-delay':-(index%5)*.09+'s'} as CSSProperties}/>)}</span>
          <span className="qj-voice-lily"/>
          <span className="qj-voice-frog-runner"><span className="qj-voice-frog"/><span className="qj-voice-croak">呱～</span></span>
        </span>
      </>}
      <span className="qj-voice-duration" aria-hidden="true">{unavailable?'无法播放':seconds!==undefined?seconds+'″':'语音'}</span>
    </button>
    {transcriptAfter&&transcriptToggle}
    </span>
    {failed&&!unavailable&&<span role="status" className="qj-voice-status">播放失败，点按重试</span>}
    {!savedText&&recognitionFailure&&voiceRecognitionNotice(recognitionFailure)&&<span className="qj-voice-status qj-voice-recognition-note">
      <span role="status">{voiceRecognitionNotice(recognitionFailure)}</span>
      {onConfigureHearing&&<button type="button" className="qj-voice-settings-link" onClick={event=>{event.stopPropagation();onConfigureHearing()}}>去听觉设置</button>}
    </span>}
    {analysisFailure&&<span role="status" className="qj-voice-status">原音理解失败{transcript?.trim()?'，已使用转写':'，未获得原音观察'}</span>}
    {savedText&&showText&&<span id={transcriptId} className="qj-voice-transcript">{savedText}</span>}
    {src&&<audio className="qj-voice-audio" ref={audioRef} src={src} preload="metadata" hidden aria-hidden="true"
      onLoadedMetadata={updateDuration} onDurationChange={updateDuration} onTimeUpdate={updateProgress}
      onPlay={e=>{if(activeVoice!==e.currentTarget)e.currentTarget.pause()}}
      onPlaying={e=>{if(activeVoice===e.currentTarget)setPlaying(true);else e.currentTarget.pause()}}
      onWaiting={()=>setPlaying(false)}
      onPause={e=>{if(activeVoice===e.currentTarget&&e.currentTarget.paused&&!pendingRef.current)activeVoice=null;setPlaying(false)}}
      onEnded={e=>{if(activeVoice===e.currentTarget)activeVoice=null;setProgress(1);setPlaying(false)}}
      onError={e=>{if(activeVoice===e.currentTarget)activeVoice=null;setPlaying(false);setUnavailable(true)}}/>}
  </span>
}
