import {useEffect,useRef,useState,type RefObject} from 'react'
import {recordFailure} from './useFailureNotice'
import {avatarPixels,callAudioBase64,colorForNative,nativePhone,type CallCommand} from './nativePhoneCall'
import {PhoneCallControls} from './PhoneCallControls'

type Props={
  id:string;name:string;avatar:RefObject<HTMLSpanElement|null>;themeRoot:RefObject<HTMLDialogElement|null>;
  onConnected:()=>void;onClose:()=>void;onStopped:(message:string)=>void;onRestore:()=>void;
  onTurn:(file:File,signal:AbortSignal,hooks?:any)=>Promise<Blob|null>
}
export function NativePhonePanel(props:Props){
  const {id}=props
  const latest=useRef(props);latest.current=props
  const [phase,setPhase]=useState('正在打开通话音频')
  const [listening,setListening]=useState(false),[ready,setReady]=useState(false)
  const [muted,setMuted]=useState(false),[speaker,setSpeaker]=useState(false)
  const [needsOverlay,setNeedsOverlay]=useState(false),[notice,setNotice]=useState('')
  const mounted=useRef(false)
  useEffect(()=>{
    let stopped=false,started=false,ownedTurn=0
    let remove:(()=>void)|undefined, cancelAvatar:(()=>void)|undefined, avatarNode:HTMLImageElement|null=null
    const abort=new AbortController()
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
      if(!stopped)latest.current.onStopped(error instanceof Error?error.message:'通话未能继续。')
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
        if(event.type==='ended'){if(event.value)latest.current.onStopped(event.value);else latest.current.onClose();return}
        if(event.type==='error'){fail(Error(event.value));return}
        if(event.type==='connected'){setReady(true);latest.current.onConnected();sendAvatar();return}
        setListening(event.type==='listening')
        if(event.type==='listening')setPhase('正在听你说话')
        if(event.type==='muted')setPhase('麦克风已静音')
        if(event.type==='playing')setPhase('正在播放回复')
        if(event.type==='utterance'&&event.turn>ownedTurn){
          ownedTurn=event.turn
          setPhase('正在识别语音并等待回复')
          void (async()=>{
            const bytes=Uint8Array.from(atob(event.value),value=>value.charCodeAt(0))
            const audio=await latest.current.onTurn(new File([bytes],'call.wav',{type:'audio/wav'}),abort.signal)
            if(abort.signal.aborted)return
            if(!audio)throw Error('通话未能继续。')
            const data=await callAudioBase64(audio)
            if(!abort.signal.aborted)await nativePhone.command({id,op:'play',data,turn:event.turn})
          })().catch(error=>{
            if(stopped)return
            const message=error instanceof Error?error.message:'通话未能继续。'
            if(message.includes('接口未返回识别文字')){
              // A quiet/empty turn is not a dropped call. Let the caller speak again.
              setNotice(recordFailure('刚才没听清，可以再说一次。','通话'))
              void nativePhone.command({id,op:'next',turn:event.turn}).catch(fail)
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
      stopped=true;mounted.current=false;abort.abort();cancelAvatar?.();remove?.()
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
    {listening&&<button type="button" className="voice-call-finish-turn" onClick={()=>void command({op:'finish'})}>说完了</button>}
    <div className="phone-live-footer">
      {needsOverlay&&ready&&<button type="button" className="phone-overlay-settings" onClick={()=>void nativePhone.overlaySettings().then(result=>setNeedsOverlay(!result.enabled)).catch(error=>setNotice(recordFailure(error.message,'通话')))}>开启桌面小窗</button>}
      <PhoneCallControls muted={muted} speaker={speaker} canRoute={ready}
        onMute={()=>{if(ready)void command({op:'mute',enabled:!muted},()=>setMuted(!muted))}}
        onSpeaker={()=>void command({op:'speaker',enabled:!speaker},()=>setSpeaker(!speaker))}
        onHangup={props.onClose}/>
    </div>
  </section>
}
