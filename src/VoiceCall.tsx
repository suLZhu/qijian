import {useEffect,useRef,useState} from 'react'
import {IconClose} from './icons'
import {PhoneCallControls} from './PhoneCallControls'
import {createVoiceTiming,saveVoiceTiming,vadSilenceMs,vadThreshold} from './voicePipeline.mjs'
import {openRealtimeTranscription,pcm16Base64} from './hearingRealtime.mjs'
import {recordUserNotice} from './safeMode.mjs'
import {recordMediaUsage,usageSite} from './usageLedger.mjs'

export type VoiceTurnHooks={
  transcript?:string
  timing:ReturnType<typeof createVoiceTiming>
  onAudio:(audio:Blob)=>void|Promise<void>
}
export type RealtimeAsrConfig={url:string;key:string;model:string;language:string;vendorId?:string;vendorName?:string;endpoint?:string}

/**
 * Foreground call pipeline: dynamic VAD, optional OpenAI realtime
 * transcription streamed while speaking, sentence-level TTS audio queue
 * playback, and barge-in (user speech stops playback and aborts the turn).
 */
export function VoiceCall({onTurn,onClose,autoStart=false,onConnected,onStopped,realtimeAsr,assistantId}:{
  onTurn:(file:File,signal:AbortSignal,hooks?:VoiceTurnHooks)=>Promise<Blob|null>
  onClose:()=>void;autoStart?:boolean;onConnected?:()=>void;onStopped?:(message:string)=>void
  realtimeAsr?:RealtimeAsrConfig|null;assistantId?:string
}){
  const [phase,setPhase]=useState('准备通话'),[error,setError]=useState(''),[muted,setMuted]=useState(false),[timingText,setTimingText]=useState('')
  const alive=useRef(true),run=useRef(0),stream=useRef<MediaStream|null>(null),recorder=useRef<MediaRecorder|null>(null)
  const context=useRef<AudioContext|null>(null),frame=useRef<number|null>(null),controller=useRef<AbortController|null>(null)
  const player=useRef<HTMLAudioElement|null>(null),url=useRef(''),finishTurn=useRef<(()=>void)|null>(null)
  const startRef=useRef<()=>void>(()=>{}),stoppedRef=useRef(onStopped)
  stoppedRef.current=onStopped
  const cleanup=()=>{run.current++;finishTurn.current=null;controller.current?.abort();controller.current=null
    if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null
    if(recorder.current?.state==='recording')recorder.current.stop();recorder.current=null
    stream.current?.getTracks().forEach(t=>t.stop());stream.current=null
    if(context.current)void context.current.close().catch(()=>{});context.current=null
    player.current?.pause();player.current=null
    if(url.current)URL.revokeObjectURL(url.current);url.current=''}
  const stopped=(message:string)=>{cleanup();setPhase('通话已停止');setError(message);stoppedRef.current?.(message)}
  useEffect(()=>{
    alive.current=true;let mounted=true
    if(autoStart)queueMicrotask(()=>{if(mounted&&!document.hidden)startRef.current()})
    const hidden=()=>{if(document.hidden&&alive.current)stopped('切到后台后通话已停止')}
    document.addEventListener('visibilitychange',hidden)
    return()=>{mounted=false;alive.current=false;document.removeEventListener('visibilitychange',hidden);cleanup()}
  },[autoStart])

  async function start(){
    cleanup();setError('');setMuted(false);const id=run.current
    try{
      if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('当前设备不支持语音通话')
      setPhase('等待麦克风权限')
      const input=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}})
      if(id!==run.current||document.hidden){input.getTracks().forEach(t=>t.stop());return}
      stream.current=input
      let analyzer:AnalyserNode|undefined,source:MediaStreamAudioSourceNode|undefined
      if(typeof AudioContext!=='undefined'){
        try{
          const ctx=new AudioContext();context.current=ctx
          const node=ctx.createAnalyser();node.fftSize=1024
          source=ctx.createMediaStreamSource(input);source.connect(node);analyzer=node
          void ctx.resume().catch(()=>{})
        }catch{/* manual handoff still works */}
      }
      const samples=new Float32Array(analyzer?.fftSize||1024)
      const level=()=>{analyzer?.getFloatTimeDomainData(samples);let sum=0;for(const v of samples)sum+=v*v;return Math.sqrt(sum/samples.length)}
      let connected=false

      const listen=()=>{
        if(id!==run.current)return
        setPhase('正在听你说话')
        const timing=createVoiceTiming()
        const abort=new AbortController();controller.current=abort
        let speaking=false,submitted=false,lastSound=0,speechStart=0,noiseFloor=0.008
        const startAt=performance.now();const chunks:Blob[]=[]
        const r=new MediaRecorder(input);recorder.current=r
        // Realtime ASR: stream PCM16 while speaking (OpenAI hearing only).
        const realtime=realtimeAsr?openRealtimeTranscription(realtimeAsr):null
        let processor:ScriptProcessorNode|undefined
        if(realtime&&context.current&&source){
          try{
            processor=context.current.createScriptProcessor(4096,1,1)
            const rate=context.current.sampleRate
            processor.onaudioprocess=e=>{if(speaking)realtime.sendAudio(pcm16Base64(e.inputBuffer.getChannelData(0),rate))}
            source.connect(processor);processor.connect(context.current.destination)
          }catch{/* fall back to file transcription */}
        }
        const stopProcessor=()=>{try{processor?.disconnect()}catch{}processor=undefined}
        finishTurn.current=()=>{
          if(id!==run.current||r.state!=='recording')return
          submitted=true;finishTurn.current=null;timing.mark('lastVoiceFrame');timing.mark('vadEnd')
          setPhase('正在处理语音');r.stop()
        }
        r.ondataavailable=e=>{if(e.data.size)chunks.push(e.data)}
        r.onerror=()=>{if(id===run.current)stopped('录音失败')}
        r.onstop=()=>{void(async()=>{
          stopProcessor()
          if(id!==run.current){realtime?.close();return}
          if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null
          finishTurn.current=null
          if(!speaking&&!submitted){realtime?.close();listen();return}
          const mime=r.mimeType||chunks[0]?.type||'audio/webm'
          const ext=mime.includes('mp4')?'m4a':mime.includes('ogg')?'ogg':mime.includes('wav')?'wav':'webm'
          const file=new File(chunks,'voice.'+ext,{type:mime})
          if(!file.size){realtime?.close();listen();return}
          // Streamed sentence audio queue with barge-in.
          const queue:Blob[]=[];let playing=false,turnDone=false,interrupted=false
          const playNext=async()=>{
            if(playing||interrupted)return
            const next=queue.shift();if(!next)return
            playing=true;setPhase('正在播放回复')
            const objectUrl=URL.createObjectURL(next);url.current=objectUrl
            const playback=new Audio(objectUrl);player.current=playback
            timing.mark('playbackStart')
            // Barge-in: sustained user voice over playback stops everything.
            let loudSince=0
            const watch=()=>{
              if(id!==run.current||interrupted||player.current!==playback)return
              const now=performance.now()
              if(level()>Math.max(0.09,vadThreshold(noiseFloor)*3)){if(!loudSince)loudSince=now
                if(now-loudSince>280){interrupted=true;queue.length=0;playback.pause();abort.abort();frame.current=null;setPhase('正在听你说话');listen();return}}
              else loudSince=0
              frame.current=requestAnimationFrame(watch)
            }
            frame.current=requestAnimationFrame(watch)
            try{
              await new Promise<void>((resolve,reject)=>{
                const finish=()=>resolve()
                playback.onended=finish
                playback.onerror=()=>reject(Error('语音播放失败'))
                abort.signal.addEventListener('abort',finish,{once:true})
                void playback.play().catch(e=>reject(e instanceof DOMException&&e.name==='NotAllowedError'
                  ?Error('助手已回复，但系统阻止了语音播放。'):Error('助手已回复，但语音播放失败。')))
              })
            }finally{
              if(!interrupted&&id===run.current){if(frame.current!==null)cancelAnimationFrame(frame.current);frame.current=null}
              URL.revokeObjectURL(objectUrl);if(url.current===objectUrl)url.current=''
              if(player.current===playback)player.current=null
              playing=false
            }
            if(interrupted||id!==run.current)return
            if(queue.length)void playNext()
            else if(turnDone)listen()
          }
          try{
            setPhase('正在识别语音并等待回复')
            let transcript:string|undefined
            if(realtime){
              try{transcript=await realtime.commit()
                // 实时识别入账（补27）：usage 有就记实报，没有未知明说。
                if(assistantId)try{const u:any=realtime.usage;recordMediaUsage(localStorage,assistantId,{at:new Date().toISOString(),model:realtimeAsr?.model||'',vendorId:realtimeAsr?.vendorId,vendor:realtimeAsr?.vendorName,site:realtimeAsr?.endpoint?usageSite(realtimeAsr.endpoint):'',subscription:false,kind:'hearing',trigger:'实时识别',ok:true,promptTokens:u?.input_tokens??u?.prompt_tokens,completionTokens:u?.output_tokens??u?.completion_tokens})}catch{}
              }catch(error){
                if(assistantId)try{recordMediaUsage(localStorage,assistantId,{at:new Date().toISOString(),model:realtimeAsr?.model||'',vendorId:realtimeAsr?.vendorId,vendor:realtimeAsr?.vendorName,site:realtimeAsr?.endpoint?usageSite(realtimeAsr.endpoint):'',subscription:false,kind:'hearing',trigger:'实时识别',ok:false,failed:true})}catch{}
                // realtime 识别失败不静默：记诊断，明示改走文件识别（可能重复计费）。
                transcript=undefined
                recordUserNotice('实时识别失败，已改用文件识别（可能重复计费）：'+(error instanceof Error?error.message:String(error)),'语音通话')
                if(id===run.current)setPhase('实时识别失败，改用文件识别…')
              }
              realtime.close()
              if(transcript)timing.mark('asrFinal')
            }
            const audio=await onTurn(file,abort.signal,{transcript,timing,onAudio:blob=>{queue.push(blob);void playNext()}})
            if(id!==run.current||interrupted)return
            if(audio){queue.push(audio);void playNext()}
            turnDone=true
            const summary=timing.summary();saveVoiceTiming(localStorage,summary)
            if(summary.firstAudioMs!==null)setTimingText('首音延迟约 '+(summary.firstAudioMs/1000).toFixed(1)+' 秒')
            if(!playing&&!queue.length)listen()
          }catch(e){
            realtime?.close()
            if(id===run.current&&!interrupted)stopped(e instanceof Error?e.message:'语音通话失败')
          }
        })()}
        try{r.start(250)}catch{stopped('无法开始通话录音');return}
        if(!connected){connected=true;onConnected?.()}
        const tick=()=>{
          if(id!==run.current||r.state!=='recording')return
          const now=performance.now(),rms=level()
          if(!speaking)noiseFloor=noiseFloor*0.95+rms*0.05
          if(rms>vadThreshold(noiseFloor)){
            if(!speaking)speechStart=now
            speaking=true;lastSound=now
          }
          const silence=vadSilenceMs({speechMs:speaking?lastSound-speechStart:0})
          if((speaking&&now-lastSound>silence)||now-startAt>(speaking?30000:120000)){
            timing.mark('lastVoiceFrame')
            // back-date vadEnd to when silence actually completed
            timing.mark('vadEnd');r.stop();return
          }
          frame.current=requestAnimationFrame(tick)
        }
        frame.current=requestAnimationFrame(tick)
      }
      listen()
    }catch(e){if(id===run.current)stopped(e instanceof Error?e.message:'无法使用麦克风')}
  }
  startRef.current=()=>void start()
  function hangup(){cleanup();onClose()}
  return <section className="voice-call" role={autoStart?undefined:'dialog'} aria-label={autoStart?undefined:'语音通话'}>
    <button data-icon-action="" type="button" className="tray-close-icon" aria-label="关闭通话" onClick={hangup}><IconClose size={16}/></button>
    <p className="phone-live-phase" role="status">{phase}</p>
    {timingText&&<p className="phone-live-timing">{timingText}</p>}
    {!autoStart&&<p>说完稍停一下，或点「说完了」。切到后台会挂断。</p>}
    {error&&<p role="alert">{error}</p>}
    {!autoStart&&(phase==='准备通话'||phase==='通话已停止')?<button type="button" onClick={()=>void start()}>开始通话</button>:null}
    {phase==='正在听你说话'&&<button type="button" className="voice-call-finish-turn" onClick={()=>finishTurn.current?.()}>说完了</button>}
    {(autoStart||phase!=='准备通话'&&phase!=='通话已停止')&&<div className="phone-live-footer"><PhoneCallControls muted={muted} speaker={false} canRoute={false}
      onMute={()=>{const next=!muted;stream.current?.getAudioTracks().forEach(track=>{track.enabled=!next});setMuted(next)}} onSpeaker={()=>{}} onHangup={hangup}/></div>}
  </section>
}
