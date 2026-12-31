import {useEffect,useRef,useState} from 'react'
import {recordFailure} from './useFailureNotice'
import {IconClose,IconMic,IconStop} from './icons'
import './ComposerVoiceRecorder.css'

type Props={
  onClose:()=>void
  onSend?:(file:File)=>Promise<boolean>
  onTranscribe?:(file:File,signal:AbortSignal)=>Promise<string>
  onUse:(text:string)=>void
  sending?:boolean
  stopSignal?:number
}
type Phase='starting'|'recording'|'stopping'|'ready'|'error'

export function ComposerVoiceRecorder({onClose,onSend,onTranscribe,onUse,sending,stopSignal=0}:Props){
  const [phase,setPhase]=useState<Phase>('starting')
  const [file,setFile]=useState<File|null>(null)
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState<'send'|'text'|null>(null)
  const [attempt,setAttempt]=useState(0)
  const recorder=useRef<MediaRecorder|null>(null)
  const live=useRef(false)
  const operation=useRef<AbortController|null>(null)
  const handledStop=useRef(stopSignal)
  useEffect(()=>{
    live.current=true
    return ()=>{live.current=false;operation.current?.abort()}
  },[])
  useEffect(()=>{
    let disposed=false, input:MediaStream|undefined, capture:MediaRecorder|undefined
    let timer:ReturnType<typeof setTimeout>|undefined
    const release=()=>{clearTimeout(timer);input?.getTracks().forEach(track=>track.stop())}
    const abandon=()=>{disposed=true;if(capture?.state==='recording')capture.stop();release()}
    const hidden=()=>{
      if(!document.hidden||disposed||capture?.state==='inactive')return
      abandon();setPhase('error');setNotice(recordFailure('切到后台，录音已取消','录音'))
    }
    document.addEventListener('visibilitychange',hidden)
    void (async()=>{
      try{
        await Promise.resolve()
        if(disposed)return
        if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw new Error('当前环境不支持麦克风录音')
        input=await navigator.mediaDevices.getUserMedia({audio:true})
        if(disposed||document.hidden){release();if(!disposed){setPhase('error');setNotice(recordFailure('切到后台，录音已取消','录音'))}return}
        const r=new MediaRecorder(input)
        capture=r;recorder.current=r
        const chunks:Blob[]=[]
        r.ondataavailable=event=>{if(!disposed&&event.data.size)chunks.push(event.data)}
        r.onerror=()=>{if(disposed)return;abandon();setPhase('error');setNotice(recordFailure('录音失败，请重试','录音'))}
        r.onstop=()=>{
          release()
          if(disposed)return
          const type=r.mimeType||chunks[0]?.type||'audio/webm'
          const ext=type.includes('mp4')?'m4a':type.includes('ogg')?'ogg':type.includes('wav')?'wav':'webm'
          const recorded=new File(chunks,'语音消息.'+ext,{type})
          if(!recorded.size){setPhase('error');setNotice(recordFailure('录音太短，请重试','录音'));return}
          setFile(recorded);setPhase('ready')
        }
        r.start(1000);setPhase('recording')
        timer=setTimeout(()=>{if(r.state==='recording')r.stop()},120000)
      }catch(error){
        release()
        if(disposed)return
        setPhase('error');setNotice(recordFailure(error instanceof DOMException&&error.name==='NotAllowedError'?'麦克风权限未授予':error instanceof Error?error.message:'无法使用麦克风','录音'))
      }
    })()
    return ()=>{
      document.removeEventListener('visibilitychange',hidden)
      abandon();if(recorder.current===capture)recorder.current=null
    }
  },[attempt])
  useEffect(()=>{
    if(stopSignal===handledStop.current)return
    if(phase==='recording'&&recorder.current?.state==='recording'){handledStop.current=stopSignal;setPhase('stopping');recorder.current.stop()}
    else if(phase==='ready'||phase==='error')handledStop.current=stopSignal
  },[stopSignal,phase])
  async function submit(kind:'send'|'text'){
    if(!file||operation.current||kind==='send'&&sending)return
    if(kind==='text'&&!onTranscribe){setNotice(recordFailure('当前未配置语音转文字','录音'));return}
    const controller=new AbortController();operation.current=controller;setBusy(kind);setNotice('')
    try{
      if(kind==='text'){
        const text=(await onTranscribe!(file,controller.signal)).trim()
        if(!text)throw new Error('没有识别到文字')
        if(live.current&&!controller.signal.aborted)onUse(text)
      }else if(await onSend?.(file)){if(live.current)onClose()}
      else if(live.current)setNotice(recordFailure('语音未发送，请重试','录音'))
    }catch(error){if(live.current&&!controller.signal.aborted)setNotice(recordFailure(error instanceof Error?error.message:'操作失败，请重试','录音'))}
    finally{if(operation.current===controller)operation.current=null;if(live.current)setBusy(null)}
  }
  return <div className="qj-compose-recorder" role="group" aria-label="录制语音消息">
    <div className="qj-compose-recorder-row">
      <button data-icon-action="" type="button" aria-label="取消录音" disabled={busy==='send'} onClick={onClose}><IconClose size={18}/></button>
      {phase==='recording'?<><div className="qj-compose-wave" aria-hidden="true">{[3,6,12,18,10,15,7,13,17,6,3].map((h,index)=><i key={index} style={{height:h,animationDelay:index*55+'ms'}}/>)}</div><span role="status">录音中</span><button data-icon-action="" type="button" aria-label="停止录音" onClick={()=>{if(recorder.current?.state==='recording'){setPhase('stopping');recorder.current.stop()}}}><IconStop size={17}/></button></>:null}
      {phase==='starting'||phase==='stopping'?<span role="status">{phase==='starting'?'正在打开麦克风…':'正在保存录音…'}</span>:null}
      {phase==='ready'?<><span role="status"><IconMic size={15}/> 录音完成</span><button type="button" disabled={!!busy} onClick={()=>void submit('text')}>{busy==='text'?'转写中…':'转文字'}</button>{onSend&&<button type="button" disabled={!!busy||sending} onClick={()=>void submit('send')}>{busy==='send'?'发送中…':'发送'}</button>}</>:null}
      {phase==='error'?<button type="button" onClick={()=>{setNotice('');setPhase('starting');setAttempt(n=>n+1)}}>重试录音</button>:null}
    </div>
    {notice&&<p className="qj-compose-recorder-notice" role="status">{notice}</p>}
  </div>
}
