import {IconMic,IconPhone,IconVolume} from './icons'

export function PhoneCallControls({muted,speaker,canRoute,onMute,onSpeaker,onHangup}:{
  muted:boolean;speaker:boolean;canRoute:boolean;onMute:()=>void;onSpeaker:()=>void;onHangup:()=>void
}){
 return <div className="phone-live-controls">
   <button type="button" className="phone-live-action" aria-pressed={muted} onClick={onMute}>
     <span><IconMic size={23}/></span>{muted?'已静音':'麦克风'}
   </button>
   <button type="button" className="phone-live-action phone-live-hangup" onClick={onHangup}>
     <span><IconPhone size={23}/></span>挂断
   </button>
   <button type="button" className="phone-live-action" aria-pressed={speaker} disabled={!canRoute} onClick={onSpeaker}>
     <span><IconVolume size={23}/></span>扬声器
   </button>
 </div>
}
