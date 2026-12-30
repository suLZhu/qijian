import {useId,useState} from 'react'
import {useFailureNotice} from './useFailureNotice'
import {SoftSelect} from './SoftSelect'
import {availableSpeechVoices,readAssistantSpeechSettings,setAssistantSpeechVoice} from './speechProtocol.mjs'
import './AssistantVoiceSettings.css'

export function AssistantVoiceSettings({assistantId}:{assistantId:string}){
 return <VoiceChoice key={assistantId} assistantId={assistantId}/>
}
function VoiceChoice({assistantId}:{assistantId:string}){
 const [{settings,scoped}]=useState(()=>readAssistantSpeechSettings(assistantId))
 const [voiceId,setVoiceId]=useState(()=>settings.profileVoiceId||'')
 const [mode,setMode]=useState('')
 const [error,setError]=useFailureNotice('语音音色')
 const hintId=useId()
 const presets=availableSpeechVoices(settings,{builtins:true,scoped})
 const trimmed=voiceId.trim()
 const selection=mode||(!trimmed?'inherit':presets.some(p=>p.voiceId===trimmed)?'preset:'+trimmed:'custom')
 function apply(value:string){
  setVoiceId(value)
  try{setAssistantSpeechVoice(assistantId,value);setError('')}
  catch{setError('语音音色未保存，请检查浏览器存储空间')}
 }
 return <section className="assistant-voice-field" aria-label="助手语音音色">
  <div className="assistant-voice-choice"><span>语音音色</span>
   <SoftSelect ariaLabel="语音音色" value={selection} options={[
    {value:'inherit',label:scoped?'使用当前助手默认':'使用全局默认'},
    ...presets.map(p=>({value:'preset:'+p.voiceId,label:p.name+' · '+p.voiceId})),
    {value:'custom',label:'自定义 Voice ID'},
   ]} onChange={value=>{
    setMode(value)
    if(value==='inherit')apply('')
    else if(value.startsWith('preset:'))apply(value.slice(7))
   }}/>
  </div>
  {selection==='custom'&&<label className="assistant-voice-custom">自定义 Voice ID
   <input type="text" value={voiceId} aria-label="语音 ID（Voice ID）" aria-describedby={hintId} maxLength={256}
    spellCheck={false} autoComplete="off" autoCapitalize="none" onChange={e=>apply(e.target.value)}/>
  </label>}
  <small id={hintId}>修改即时保存，只对当前助手生效。留空时使用{scoped?'当前助手设置的默认音色':'全局语音音色'}。</small>
  {error&&<p role="status">{error}</p>}
 </section>
}
