import {useEffect,useRef,useState} from 'react'
import {IconClose} from './icons'
import {PhoneCallControls} from './PhoneCallControls'

/** Foreground, half-duplex call: record one utterance, process, play, then listen again. */
export function VoiceCall({onTurn,onClose,autoStart=false,onConnected,onStopped}:{onTurn:(file:File,signal:AbortSignal)=>Promise<Blob>;onClose:()=>void;autoStart?:boolean;onConnected?:()=>void;onStopped?:(message:string)=>void}){
  const [phase,setPhase]=useState('准备通话'),[error,setError]=useState('')
  const alive=useRef(true),run=useRef(0),stream=useRef<MediaStream|null>(null),recorder=useRef<MediaRecorder|null>(null),context=useRef<AudioContext|null>(null),frame=useRef<number|null>(null),controller=useRef<AbortController|null>(null),player=useRef<HTMLAudioElement|null>(null),url=useRef('')
  const cleanup=()=>{run.current++;finishTurn.current=null;controller.current?.abort();controller.current=null;if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null;if(recorder.current?.state==='recording')recorder.current.stop();recorder.current=null;stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;if(context.current)void context.current.close().catch(()=>{});context.current=null;player.current?.pause();player.current=null;if(url.current)URL.revokeObjectURL(url.current);url.current=''}
  const [muted,setMuted]=useState(false)
  const startRef=useRef<()=>void>(()=>{}),finishTurn=useRef<(()=>void)|null>(null)
  const stoppedRef=useRef(onStopped)
  stoppedRef.current=onStopped
  const stopped=(message:string)=>{cleanup();setPhase('通话已停止');setError(message);stoppedRef.current?.(message)}
  useEffect(()=>{
    alive.current=true
    let mounted=true
    if(autoStart)queueMicrotask(()=>{if(mounted&&!document.hidden)startRef.current()})
    const hidden=()=>{if(document.hidden&&alive.current)stopped('切到后台后通话已停止')}
    document.addEventListener('visibilitychange',hidden)
    return()=>{mounted=false;alive.current=false;document.removeEventListener('visibilitychange',hidden);cleanup()}
  },[autoStart])
  async function start(){
    cleanup();setError('');setMuted(false);const id=run.current;const abort=new AbortController();controller.current=abort
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('当前设备不支持语音通话')
      setPhase('等待麦克风权限');const input=await navigator.mediaDevices.getUserMedia({audio:true});if(id!==run.current||document.hidden){input.getTracks().forEach(t=>t.stop());return}stream.current=input
      // Automatic turn detection is optional: a suspended/unsupported audio
      // graph must not block recording or a manual handoff of the utterance.
      let analyzer:AnalyserNode|undefined
      if(typeof AudioContext!=='undefined'){
        try{
          const ctx=new AudioContext();context.current=ctx
          const node=ctx.createAnalyser();node.fftSize=1024
          ctx.createMediaStreamSource(input).connect(node);analyzer=node
          void ctx.resume().catch(()=>{})
        }catch{ /* The manual handoff still uses the microphone stream. */ }
      }
      const samples=new Float32Array(analyzer?.fftSize||1024)
      let connected=false
      const listen=()=>{
        if(id!==run.current)return
        setPhase('正在听你说话');let speaking=false,submitted=false,lastSound=0;const startAt=performance.now();const chunks:Blob[]=[];const r=new MediaRecorder(input);recorder.current=r
        finishTurn.current=()=>{
          if(id!==run.current||r.state!=='recording')return
          submitted=true;finishTurn.current=null;setPhase('正在处理语音');r.stop()
        }
        r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
        r.onerror=()=>{if(id===run.current)stopped('录音失败')}
        r.onstop=()=>{void(async()=>{
          if(id!==run.current)return
          if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null
          finishTurn.current=null
          if(!speaking&&!submitted){listen();return}
          const mime=r.mimeType||chunks[0]?.type||'audio/webm',ext=mime.includes('mp4')?'m4a':mime.includes('ogg')?'ogg':mime.includes('wav')?'wav':'webm';const file=new File(chunks,'voice.'+ext,{type:mime});if(!file.size){listen();return}
          try{setPhase('正在识别语音并等待回复');const audio=await onTurn(file,abort.signal);if(id!==run.current)return;const objectUrl=URL.createObjectURL(audio);url.current=objectUrl;const playback=new Audio(objectUrl);player.current=playback;setPhase('正在播放回复');await new Promise<void>((resolve,reject)=>{const finish=()=>{abort.signal.removeEventListener('abort',finish);resolve()};playback.onended=finish;playback.onerror=()=>{abort.signal.removeEventListener('abort',finish);reject(Error('语音播放失败'))};abort.signal.addEventListener('abort',finish,{once:true});void playback.play().catch(error=>{abort.signal.removeEventListener('abort',finish);reject(error instanceof DOMException&&error.name==='NotAllowedError'?Error('助手已回复，但系统阻止了语音播放。'):Error('助手已回复，但语音播放失败。'))})});if(id!==run.current)return;player.current=null;URL.revokeObjectURL(objectUrl);url.current='';listen()}
          catch(e){if(id===run.current)stopped(e instanceof Error?e.message:'语音通话失败')}
        })()}
        try{r.start(250)}catch{stopped('无法开始通话录音');return}
        if(!connected){connected=true;onConnected?.()}
        const tick=()=>{if(id!==run.current||r.state!=='recording')return;analyzer?.getFloatTimeDomainData(samples);let sum=0;for(const v of samples)sum+=v*v;const now=performance.now();if(Math.sqrt(sum/samples.length)>0.025){speaking=true;lastSound=now}if((speaking&&now-lastSound>900)||now-startAt>(speaking?20000:120000)){r.stop();return}frame.current=requestAnimationFrame(tick)};frame.current=requestAnimationFrame(tick)
      };listen()
    }catch(e){if(id===run.current)stopped(e instanceof Error?e.message:'无法使用麦克风')}
  }
  startRef.current=()=>void start()
  function hangup(){cleanup();onClose()}
  return <section className="voice-call" role={autoStart?undefined:'dialog'} aria-label={autoStart?undefined:'语音通话'}><button data-icon-action="" type="button" className="tray-close-icon" aria-label="关闭通话" onClick={hangup}><IconClose size={16}/></button><p className="phone-live-phase" role="status">{phase}</p>{!autoStart&&<p>说完稍停一下，或点「说完了」。切到后台会挂断。</p>}{error&&<p role="alert">{error}</p>}{!autoStart&&(phase==='准备通话'||phase==='通话已停止')?<button type="button" onClick={()=>void start()}>开始通话</button>:null}{phase==='正在听你说话'&&<button type="button" className="voice-call-finish-turn" onClick={()=>finishTurn.current?.()}>说完了</button>}{(autoStart||phase!=='准备通话'&&phase!=='通话已停止')&&<div className="phone-live-footer"><PhoneCallControls muted={muted} speaker={false} canRoute={false}
    onMute={()=>{const next=!muted;stream.current?.getAudioTracks().forEach(track=>{track.enabled=!next});setMuted(next)}} onSpeaker={()=>{}} onHangup={hangup}/></div>}</section>
}
