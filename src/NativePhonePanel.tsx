import {useEffect,useRef,useState,type RefObject} from 'react'
import {recordFailure} from './useFailureNotice'
import {avatarPixels,callAudioBase64,colorForNative,nativePhone,type CallCommand} from './nativePhoneCall'
import {PhoneCallControls} from './PhoneCallControls'
import {createVoiceTiming,saveVoiceTiming} from './voicePipeline.mjs'
import type {VoiceTurnHooks} from './VoiceCall'

type Props={
  id:string;name:string;avatar:RefObject<HTMLSpanElement|null>;themeRoot:RefObject<HTMLDialogElement|null>;
  onConnected:()=>void;onClose:()=>void;onStopped:(message:string)=>void;onRestore:()=>void;
  onTurn:(file:File,signal:AbortSignal,hooks?:VoiceTurnHooks)=>Promise<Blob|null>
}
type Turn={
  token:number;abort:AbortController;queue:Blob[];playing:boolean;done:boolean;heard:boolean;finishing:boolean;
  timing:ReturnType<typeof createVoiceTiming>;resume?:()=>void
}
export function NativePhonePanel(props:Props){
  const {id}=props
  const latest=useRef(props);latest.current=props
  const [phase,setPhase]=useState('正在打开通话音频')
  const [listening,setListening]=useState(false),[ready,setReady]=useState(false),[interruptible,setInterruptible]=useState(false)
  const [muted,setMuted]=useState(false),[speaker,setSpeaker]=useState(false)
  const [needsOverlay,setNeedsOverlay]=useState(false),[notice,setNotice]=useState('')
  const mounted=useRef(false),turnRef=useRef(0)
  useEffect(()=>{
    let stopped=false,started=false,ownedTurn=0
    let remove:(()=>void)|undefined, cancelAvatar:(()=>void)|undefined, avatarNode:HTMLImageElement|null=null
    let active:Turn|null=null,priorWork:Promise<void>=Promise.resolve()
    const current=(turn:Turn)=>!stopped&&active===turn&&!turn.abort.signal.aborted
    function cancelTurn(){
      if(active){active.abort.abort();active.queue.length=0;active.resume?.();active.resume=undefined;active=null}
      turnRef.current=0;setInterruptible(false)
    }
    function finish(turn:Turn){
      if(!current(turn)||turn.finishing)return
      turn.finishing=true
      if(turn.heard)saveVoiceTiming(localStorage,turn.timing.summary())
      void nativePhone.command({id,op:'next',turn:turn.token}).then(()=>{
        if(current(turn)){active=null;turnRef.current=0;setInterruptible(false)}
      }).catch(error=>{if(current(turn))fail(error)})
    }
    // Native playback completion, not promise/HTTP completion, advances the queue.
    // Only one segment crosses the bridge at once. Two waiting blobs cap memory;
    // TTS can still generate ahead of playback without stalling the model stream.
    function pump(turn:Turn){
      if(!current(turn)||turn.playing||turn.finishing)return
      const next=turn.queue.shift()
      if(turn.queue.length<2){turn.resume?.();turn.resume=undefined}
      if(!next){if(turn.done)finish(turn);return}
      turn.playing=true
      void (async()=>{
        const data=await callAudioBase64(next)
        if(!current(turn))return
        await nativePhone.command({id,op:'play',data,turn:turn.token,stream:true})
      })().catch(error=>{if(current(turn))fail(error)})
    }
    function enqueue(turn:Turn,audio:Blob):void|Promise<void>{
      if(!current(turn)||!audio.size)return
      turn.heard=true;turn.queue.push(audio);pump(turn)
      if(turn.queue.length>=2)return new Promise<void>(resolve=>{turn.resume=resolve})
    }

    mounted.current=true
    const sendAvatar=()=>{
      const img=latest.current.avatar.current?.querySelector('img')||null
      if(img!==avatarNode){
        cancelAvatar?.()
        avatarNode=img
        img?.addEventListener('load',sendAvatar)
        cancelAvatar=()=>img?.removeEventListener('load',sendAvatar)
      }
      const data=img?avatarPixels(img):''
      if(data&&!stopped)void nativePhone.command({id,op:'avatar',data}).catch(()=>{})
    }
    function fail(error:unknown){
      if(!stopped){cancelTurn();latest.current.onStopped(error instanceof Error?error.message:'通话未能继续。')}
    }
    function checkOverlay(){
      if(document.hidden||!started)return
      void nativePhone.overlayStatus().then(result=>{if(!stopped)setNeedsOverlay(!result.enabled)}).catch(()=>{})
    }
    window.addEventListener('focus',checkOverlay)
    document.addEventListener('visibilitychange',checkOverlay)
    void (async()=>{
      const subscription=await nativePhone.addListener('call',event=>{
        if(stopped||event.id!==id)return
        if(event.type==='restore'){latest.current.onRestore();return}
        if(event.type==='ended'){cancelTurn();if(event.value)latest.current.onStopped(event.value);else latest.current.onClose();return}
        if(event.type==='error'){fail(Error(event.value));return}
        if(event.type==='connected'){setReady(true);latest.current.onConnected();sendAvatar();return}
        if(['playing','played','interrupted'].includes(event.type)&&active?.token!==event.turn)return
        if(event.type==='utterance'&&event.turn<=ownedTurn)return
        setListening(event.type==='listening')
        if(event.type==='listening')setPhase('正在听你说话')
        if(event.type==='muted')setPhase('麦克风已静音')
        if(event.type==='playing'&&active?.token===event.turn){setPhase('正在播放回复');active.timing.mark('playbackStart')}
        if(event.type==='played'&&active?.token===event.turn){
          active.playing=false;pump(active);return
        }
        if(event.type==='interrupted'){
          if(active?.token===event.turn){cancelTurn();setPhase('正在听你说话')}
          return
        }
        if(event.type==='utterance'&&event.turn>ownedTurn){
          ownedTurn=event.turn
          cancelTurn()
          const turn:Turn={token:event.turn,abort:new AbortController(),queue:[],playing:false,done:false,heard:false,finishing:false,timing:createVoiceTiming()}
          active=turn;turnRef.current=turn.token;setInterruptible(true)
          turn.timing.mark('vadEnd');setPhase('正在识别语音并等待回复')
          // A barge-in cancels the old request immediately. Wait for its
          // existing send() cleanup before entering the same conversation.
          priorWork=priorWork.catch(()=>{}).then(async()=>{
            if(!current(turn))return
            const bytes=Uint8Array.from(atob(event.value),value=>value.charCodeAt(0))
            const audio=await latest.current.onTurn(new File([bytes],'call.wav',{type:'audio/wav'}),turn.abort.signal,
              {timing:turn.timing,onAudio:blob=>enqueue(turn,blob)})
            if(!current(turn))return
            if(audio&&!turn.heard)await enqueue(turn,audio)
            if(!current(turn))return
            if(!turn.heard)throw Error('通话未能继续。')
            turn.done=true;pump(turn)
          }).catch(error=>{
            if(!current(turn))return
            const message=error instanceof Error?error.message:'通话未能继续。'
            if(message.includes('接口未返回识别文字')||message.includes('语音合成失败')){
              setNotice(recordFailure(message.includes('接口未返回识别文字')?'刚才没听清，可以再说一次。':message,'通话'))
              turn.done=true;pump(turn)
            }else fail(error)
          })
        }
      })
      if(stopped){await subscription.remove();return}
      remove=()=>{void subscription.remove()}
      const root=latest.current.themeRoot.current
      started=true
      const result=await nativePhone.start({id,name:latest.current.name,
        ...(root?{surface:colorForNative(root,'--bg-page'),ink:colorForNative(root,'--text-primary'),line:colorForNative(root,'--border-color')}:{})})
      if(!stopped)setNeedsOverlay(!result.overlay)
    })().catch(fail)
    return ()=>{
      stopped=true;mounted.current=false;if(active){active.abort.abort();active.queue.length=0;active.resume?.();active=null}turnRef.current=0;cancelAvatar?.();remove?.()
      window.removeEventListener('focus',checkOverlay)
      document.removeEventListener('visibilitychange',checkOverlay)
      if(started)void nativePhone.stop({id}).catch(()=>{})
    }
  },[id])
  async function command(options:Omit<CallCommand,'id'>,done?:()=>void){
    setNotice('')
    try{await nativePhone.command({id,...options});if(mounted.current)done?.()}
    catch(error){if(mounted.current)setNotice(recordFailure(error instanceof Error?error.message:'通话操作未生效。','通话'))}
  }
  return <section className="voice-call phone-native-call">
    <p className="phone-live-phase" role="status">{phase}</p>
    {!!notice&&<p role="alert">{notice}</p>}
    {listening&&!muted&&<button type="button" className="voice-call-finish-turn" onClick={()=>void command({op:'finish'})}>说完了</button>}
    {interruptible&&!listening&&<button type="button" className="voice-call-finish-turn" onClick={()=>void command({op:'interrupt',turn:turnRef.current})}>打断</button>}
    <div className="phone-live-footer">
      {needsOverlay&&ready&&<button type="button" className="phone-overlay-settings" onClick={()=>void nativePhone.overlaySettings().then(result=>setNeedsOverlay(!result.enabled)).catch(error=>setNotice(recordFailure(error.message,'通话')))}>开启桌面小窗</button>}
      <PhoneCallControls muted={muted} speaker={speaker} canRoute={ready}
        onMute={()=>{if(ready)void command({op:'mute',enabled:!muted},()=>setMuted(!muted))}}
        onSpeaker={()=>void command({op:'speaker',enabled:!speaker},()=>setSpeaker(!speaker))}
        onHangup={props.onClose}/>
    </div>
  </section>
}
