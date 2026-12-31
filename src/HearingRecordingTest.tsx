import {useCallback,useEffect,useRef,useState} from 'react'
import {recordFailure} from './useFailureNotice'
import './HearingRecordingTest.css'

type Phase='idle'|'permission'|'recording'|'encoding'|'recognizing'
type Capture={
  abort:AbortController
  pointerId?:number
  stream?:MediaStream
  recorder?:MediaRecorder
  timer?:ReturnType<typeof setTimeout>
}

function release(capture:Capture){
  clearTimeout(capture.timer)
  capture.stream?.getTracks().forEach(track=>track.stop())
  capture.stream=undefined
}

function discard(capture:Capture){
  capture.abort.abort()
  if(capture.recorder){
    capture.recorder.onstop=null
    capture.recorder.onerror=null
    capture.recorder.ondataavailable=null
    if(capture.recorder.state!=='inactive')capture.recorder.stop()
  }
  release(capture)
}

export function HearingRecordingTest({runTest,disabled,onBusyChange}:{runTest:(file:File,signal:AbortSignal)=>Promise<string>;disabled:boolean;onBusyChange:(busy:boolean)=>void}){
  const capture=useRef<Capture|null>(null)
  const [phase,setPhase]=useState<Phase>('idle')
  const [notice,setNotice]=useState('')
  const [transcript,setTranscript]=useState('')
  const busy=phase!=='idle'

  const end=useCallback((current:Capture,message='')=>{
    if(capture.current!==current)return
    capture.current=null
    discard(current)
    setPhase('idle')
    setNotice(message?recordFailure(message,'听觉试测'):'')
    onBusyChange(false)
  },[onBusyChange])

  useEffect(()=>{
    const onHidden=()=>{
      if(document.hidden&&capture.current)end(capture.current,'切到后台，试测已取消')
    }
    document.addEventListener('visibilitychange',onHidden)
    return ()=>{
      document.removeEventListener('visibilitychange',onHidden)
      const current=capture.current
      capture.current=null
      if(current)discard(current)
    }
  },[end])

  function finish(current:Capture){
    if(capture.current!==current)return
    current.pointerId=undefined
    if(!current.recorder){
      end(current,'麦克风尚未就绪，授权后请重新按住说话')
      return
    }
    if(current.recorder.state==='inactive')return
    clearTimeout(current.timer)
    setPhase('encoding')
    current.recorder.stop()
  }

  async function start(pointerId?:number){
    if(disabled||capture.current)return
    if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'){
      setNotice(recordFailure('当前设备不支持麦克风录音','听觉试测'))
      return
    }
    const current:Capture={abort:new AbortController(),pointerId}
    capture.current=current
    onBusyChange(true)
    setPhase('permission')
    setNotice('')
    setTranscript('')
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true})
      current.stream=stream
      if(capture.current!==current){release(current);return}
      if(document.hidden){end(current,'切到后台，试测已取消');return}
      const recorder=new MediaRecorder(stream)
      current.recorder=recorder
      const chunks:Blob[]=[]
      recorder.ondataavailable=event=>{if(event.data.size&&capture.current===current)chunks.push(event.data)}
      recorder.onerror=()=>end(current,'录音失败，请重试')
      recorder.onstop=()=>{
        release(current)
        if(capture.current!==current)return
        const type=recorder.mimeType||chunks[0]?.type||'audio/webm'
        const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':type.includes('wav')?'wav':'webm'
        const file=new File(chunks,'speech-test.'+ext,{type})
        if(!file.size){end(current,'录音太短，请重新按住说话');return}
        current.pointerId=undefined
        setPhase('recognizing')
        void (async()=>{
          try{
            const text=await runTest(file,current.abort.signal)
            if(capture.current!==current)return
            setTranscript(text)
            end(current)
          }catch(error){
            end(current,error instanceof Error?error.message:'识别失败，请重试')
          }
        })()
      }
      recorder.start(250)
      current.timer=setTimeout(()=>finish(current),20000)
      setPhase('recording')
    }catch(error){
      end(current,error instanceof DOMException&&['NotAllowedError','SecurityError'].includes(error.name)?'麦克风权限未授予':'无法使用麦克风，请检查设备与权限')
    }
  }

  function stopPointer(pointerId:number,cancel:boolean){
    const current=capture.current
    if(!current||current.pointerId!==pointerId)return
    current.pointerId=undefined
    if(cancel)end(current,'录音已取消')
    else finish(current)
  }

  return <section className="hearing-recording-test" aria-label="录音试测">
    <div className="media-settings-actions">
      <button type="button" className="hearing-hold-to-test"
        disabled={disabled||phase==='encoding'||phase==='recognizing'}
        onPointerDown={event=>{
          if(event.button!==0||!event.isPrimary||capture.current)return
          event.currentTarget.setPointerCapture(event.pointerId)
          void start(event.pointerId)
        }}
        onPointerUp={e=>stopPointer(e.pointerId,false)}
        onPointerCancel={e=>stopPointer(e.pointerId,true)}
        onLostPointerCapture={e=>stopPointer(e.pointerId,true)}
        onContextMenu={e=>e.preventDefault()}
        onClick={event=>{
          if(event.detail!==0)return
          if(capture.current)finish(capture.current)
          else void start()
        }}>{phase==='permission'?'正在打开麦克风…':phase==='recording'?(capture.current?.pointerId===undefined?'录音中 · 按下识别':'录音中 · 松开识别'):phase==='encoding'?'正在处理录音…':phase==='recognizing'?'正在识别…':'按住说话试测'}</button>
      {busy&&<button type="button" onClick={()=>{if(capture.current)end(capture.current,'试测已取消')}}>取消试测</button>}
    </div>
    {(notice||transcript)&&<p className="media-settings-notice hearing-test-result" role="status">{notice||transcript}</p>}
  </section>
}
