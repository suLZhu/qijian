import {useEffect,useRef,useState} from 'react'
import {IconClose} from './icons'

/** Foreground, half-duplex call: record one utterance, process, play, then listen again. */
export function VoiceCall({onTurn,onClose,autoStart=false,onConnected,onStopped}:{onTurn:(file:File,signal:AbortSignal)=>Promise<Blob>;onClose:()=>void;autoStart?:boolean;onConnected?:()=>void;onStopped?:(message:string)=>void}){
  const [phase,setPhase]=useState('准备通话'),[error,setError]=useState('')
  const alive=useRef(true),run=useRef(0),stream=useRef<MediaStream|null>(null),recorder=useRef<MediaRecorder|null>(null),context=useRef<AudioContext|null>(null),frame=useRef<number|null>(null),controller=useRef<AbortController|null>(null),player=useRef<HTMLAudioElement|null>(null),url=useRef('')
  const cleanup=()=>{run.current++;controller.current?.abort();controller.current=null;if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null;if(recorder.current?.state==='recording')recorder.current.stop();recorder.current=null;stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;if(context.current)void context.current.close().catch(()=>{});context.current=null;player.current?.pause();player.current=null;if(url.current)URL.revokeObjectURL(url.current);url.current=''}
  const startRef=useRef<()=>void>(()=>{})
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
    cleanup();setError('');const id=run.current;const abort=new AbortController();controller.current=abort
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined'||typeof AudioContext==='undefined')throw Error('当前设备不支持语音通话')
      setPhase('等待麦克风权限');const input=await navigator.mediaDevices.getUserMedia({audio:true});if(id!==run.current||document.hidden){input.getTracks().forEach(t=>t.stop());return}stream.current=input
      const ctx=new AudioContext();context.current=ctx;await ctx.resume();if(id!==run.current)return
      const analyzer=ctx.createAnalyser();analyzer.fftSize=1024;ctx.createMediaStreamSource(input).connect(analyzer);const samples=new Float32Array(analyzer.fftSize)
      let connected=false
      const listen=()=>{
        if(id!==run.current)return
        setPhase('正在听你说话');let speaking=false,lastSound=0;const startAt=performance.now();const chunks:Blob[]=[];const r=new MediaRecorder(input);recorder.current=r
        r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
        r.onerror=()=>{if(id===run.current)stopped('录音失败')}
        r.onstop=()=>{void(async()=>{
          if(id!==run.current)return
          if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null
          if(!speaking){listen();return}
          const mime=r.mimeType||'audio/webm',ext=mime.includes('mp4')?'m4a':mime.includes('ogg')?'ogg':'webm';const file=new File(chunks,'voice.'+ext,{type:mime});if(!file.size){listen();return}
          try{setPhase('正在回复');const audio=await onTurn(file,abort.signal);if(id!==run.current)return;const objectUrl=URL.createObjectURL(audio);url.current=objectUrl;const playback=new Audio(objectUrl);player.current=playback;setPhase('正在播放回复');await new Promise<void>((resolve,reject)=>{const finish=()=>{abort.signal.removeEventListener('abort',finish);resolve()};playback.onended=finish;playback.onerror=()=>{abort.signal.removeEventListener('abort',finish);reject(Error('语音播放失败'))};abort.signal.addEventListener('abort',finish,{once:true});void playback.play().catch(error=>{abort.signal.removeEventListener('abort',finish);reject(error)})});if(id!==run.current)return;player.current=null;URL.revokeObjectURL(objectUrl);url.current='';listen()}
          catch(e){if(id===run.current)stopped(e instanceof Error?e.message:'语音通话失败')}
        })()}
        r.start(250)
        if(!connected){connected=true;onConnected?.()}
        const tick=()=>{if(id!==run.current||r.state!=='recording')return;analyzer.getFloatTimeDomainData(samples);let sum=0;for(const v of samples)sum+=v*v;const now=performance.now();if(Math.sqrt(sum/samples.length)>0.025){speaking=true;lastSound=now}if((speaking&&now-lastSound>900)||now-startAt>20000){r.stop();return}frame.current=requestAnimationFrame(tick)};frame.current=requestAnimationFrame(tick)
      };listen()
    }catch(e){if(id===run.current)stopped(e instanceof Error?e.message:'无法使用麦克风')}
  }
  startRef.current=()=>void start()
  return <section className="voice-call" role={autoStart?undefined:'dialog'} aria-label={autoStart?undefined:'语音通话'}><button data-icon-action="" type="button" className="tray-close-icon" aria-label="关闭通话" onClick={()=>{cleanup();onClose()}}><IconClose size={16}/></button><p role="status">{phase}</p><p>轮流说话：听完一句后助手会回复。离开页面或切到后台会挂断。</p>{error&&<p role="alert">{error}</p>}{!autoStart&&(phase==='准备通话'||phase==='通话已停止')?<button type="button" onClick={()=>void start()}>开始通话</button>:null}{(autoStart||phase!=='准备通话'&&phase!=='通话已停止')&&<button type="button" onClick={()=>{cleanup();onClose()}}>挂断</button>}</section>
}
