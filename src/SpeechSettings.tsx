import {MaskedInput} from './MaskedInput'
import {recordFailure} from './useFailureNotice'
import {ExpandableTextarea} from './ExpandableTextarea'
import {useEffect,useId,useLayoutEffect,useRef,useState} from 'react'
import type {Vendor} from './vendors.mjs'
import {orderedKeys} from './vendors.mjs'
import {SoftSelect} from './SoftSelect'
import {recordVoiceAttempt,httpStatusFromError} from './usageLedger.mjs'
import {SPEECH_COMPATIBLE_PRESETS,DEFAULT_ELEVENLABS_MODEL,ELEVENLABS_ENDPOINT,ELEVENLABS_MODELS,elevenLabsSupportsSpeed,availableSpeechVoices,normalizeSpeechEndpoint,readAssistantSpeechKey,readAssistantSpeechSettings,saveAssistantSpeechSettings,speechVoiceId,speechVoiceScope,synthesizeConfiguredSpeech,generatedVoiceFile,withSpeechVoiceId,speechModelOptions,speechVendorUsable,type SpeechSettings} from './speechProtocol.mjs'
import {VoiceMessage} from './VoiceMessage'
import {readClipboardText} from './nativeSystem.mjs'
import {QjChevron} from './icons'

const SPEECH_EXAMPLE='你好，这是一段试听语音。'
export function SpeechSettingsForm({vendors,voiceAssistantId}:{vendors:Vendor[];voiceAssistantId?:string}){
  return <SpeechForm key={voiceAssistantId} vendors={vendors} assistantId={voiceAssistantId}/>
}
function SpeechForm({vendors,assistantId}:{vendors:Vendor[];assistantId?:string}){
  const [settings,setSettings]=useState(()=>{
    const {settings}=readAssistantSpeechSettings(assistantId)
    return settings.profileVoiceId?withSpeechVoiceId(settings,settings.profileVoiceId):settings
  })
  const [keys,setKeys]=useState<Record<string,string>>({})
  const [sample,setSample]=useState(SPEECH_EXAMPLE)
  const [result,setResult]=useState('')
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const active=useRef<AbortController|null>(null)
  const modelInputId=useId()
  const apiKeyInputId=useId()
  const pasteEpoch=useRef(0)
  const official=settings.provider==='elevenlabs'
  const independent=settings.source==='independent'||(!settings.source&&official)
  const supportedEndpoint=normalizeSpeechEndpoint(settings.endpoint||(official?ELEVENLABS_ENDPOINT:''))
  const keySlot=settings.provider+'|'+(supportedEndpoint||settings.endpoint||'')
  const key=keys[keySlot]??readAssistantSpeechKey(assistantId,settings)
  const vendor=!independent?vendors.find(v=>v.id===settings.vendor):undefined
  const models=speechModelOptions(vendor)
  const [presetName,setPresetName]=useState('')
  const [presetId,setPresetId]=useState('')
  const [voiceMode,setVoiceMode]=useState('')
  const presetScope=speechVoiceScope(settings)
  const savedPresets=(settings.voicePresets||[]).filter(item=>item.scope===presetScope)
  const presets=availableSpeechVoices(settings,{builtins:true,scoped:true})
  const voice=speechVoiceId(settings)
  const voiceSelection=voiceMode||(presets.some(item=>item.voiceId===voice)?'preset:'+voice:'custom')
  const patch=(partial:Partial<SpeechSettings>)=>{setSettings(prev=>({...prev,...partial}));setResult('');setNotice('')}
  const chooseVoice=(value:string)=>{setSettings(prev=>withSpeechVoiceId(prev,value));setResult('');setNotice('')}
  const applySource=(next:'vendor'|'independent',provider:SpeechSettings['provider'])=>{
    setVoiceMode('')
    patch({source:next,provider,endpoint:settings.provider!==provider?'':settings.endpoint,
      ...(settings.speed&&provider==='elevenlabs'?{speed:Math.min(1.2,settings.speed)}:{})})
  }
  useEffect(()=>()=>active.current?.abort(),[])
  useLayoutEffect(()=>()=>{pasteEpoch.current++},[keySlot,independent,busy])
  const replaceKey=(value:string)=>{
    setKeys(prev=>({...prev,[keySlot]:value}));setResult('');setNotice('')
  }
  async function pasteKey(){
    const epoch=++pasteEpoch.current
    const value=(await readClipboardText()).trim()
    if(epoch!==pasteEpoch.current)return
    if(!/^[\x21-\x7e]{1,2048}$/u.test(value)){
      setNotice(recordFailure(value?'剪贴板里不像是一整段 API Key，原值未更改。':'没读到可粘贴的内容，原值未更改。','语音'))
      return
    }
    replaceKey(value)
    setNotice('已粘贴 API Key，尚未保存。')
  }
  useEffect(()=>()=>{if(result)URL.revokeObjectURL(result)},[result])

  function validate():SpeechSettings{
    if(independent&&!supportedEndpoint)throw new Error('请填写有效的 Base URL')
    if(independent&&(!key.trim()||/[\r\n]/u.test(key.trim())))throw new Error('请填写有效的 API Key')
    if(!independent&&(!vendor||!orderedKeys(vendor.keys).some(item=>item.value)))throw new Error('请选择已配置 API Key 的供应商')
    if(!official&&!settings.model.trim())throw new Error('请填写语音模型')
    if(official&&!/^[A-Za-z0-9_-]{1,128}$/u.test(voice))throw new Error('请填写有效的 Voice ID')
    return {...settings,source:independent?'independent':'vendor',endpoint:independent?supportedEndpoint:settings.endpoint,profileVoiceId:''}
  }
  function save(){
    const persisted=saveAssistantSpeechSettings(assistantId,validate(),independent?{apiKey:key}:{})
    setSettings(persisted)
    setNotice(assistantId?'已保存当前助手的语音配置':'语音配置已保存')
  }
  async function testVoice(){
    if(active.current)return
    let draft:SpeechSettings
    try{draft=validate()}catch(error){setNotice(recordFailure(error instanceof Error?error.message:'语音配置不完整','语音'));return}
    const controller=new AbortController()
    active.current=controller
    let timedOut=false
    const timer=setTimeout(()=>{timedOut=true;controller.abort()},45000)
    setBusy(true);setResult('');setNotice('正在生成试听…')
    // 试测成功失败都入账（账侧复扫 P1-5）：真发出才记，没发出不虚记。
    let attempt:any=null
    try{
      const speechResult=await synthesizeConfiguredSpeech({assistantId,vendors,settings:draft,apiKey:independent?key:undefined,text:sample,signal:controller.signal,onAttempt:(info:any)=>{attempt=info}})
      const {audio}=speechResult
      if(assistantId)try{recordVoiceAttempt(localStorage,assistantId,speechResult,{ok:true,trial:true})}catch{}
      const file=await generatedVoiceFile(audio)
      controller.signal.throwIfAborted()
      setResult(URL.createObjectURL(file))
      setNotice('试听已生成；若未自动播放，可点语音条。试听不会保存配置。')
    }catch(error){
      if(assistantId&&attempt)try{recordVoiceAttempt(localStorage,assistantId,attempt,{ok:false,trial:true,status:httpStatusFromError(error)})}catch{}
      if(controller.signal.aborted&&!timedOut)setNotice(recordFailure('已停止等待，已发出的请求可能仍在执行','语音'))
      else if(timedOut||(error instanceof Error&&/timeout|超时/iu.test(error.message)))setNotice(recordFailure('语音请求超时，请重试','语音'))
      else if(error instanceof TypeError)setNotice(recordFailure('无法连接语音服务，请检查网络和接口地址','语音'))
      else setNotice(recordFailure(error instanceof Error?error.message:'试听失败','语音'))
    }finally{
      clearTimeout(timer)
      active.current=null
      setBusy(false)
    }
  }

  return <section className="settings-form media-settings speech-settings" aria-label="语音设置">
    <header className="settings-form-heading"><h2>语音设置</h2></header>
    <div className="settings-form-row">
      <span>接口来源</span>
      <SoftSelect ariaLabel="语音接口来源" disabled={busy} value={independent?'independent':'vendor'} onChange={value=>applySource(value==='independent'?'independent':'vendor',value==='independent'?settings.provider:'compatible')}
        options={[{value:'vendor',label:'复用已配置供应商'},{value:'independent',label:'独立接口配置'}]}/>
    </div>
    {independent?<><div className="settings-form-row">
      <span>接口协议</span>
      <SoftSelect ariaLabel="语音供应商" disabled={busy} value={settings.provider} onChange={value=>applySource('independent',value==='elevenlabs'?'elevenlabs':'compatible')}
        options={[{value:'compatible',label:'OpenAI 兼容（含硅基流动）'},{value:'elevenlabs',label:'ElevenLabs'}]}/>
    </div>
    {!official&&<div className="settings-form-row"><span>语音预设</span>
      <SoftSelect ariaLabel="语音预设" disabled={busy} value={SPEECH_COMPATIBLE_PRESETS.find(item=>item.endpoint===settings.endpoint&&item.model===settings.model)?.id||''}
        options={[{value:'',label:'自定义'},...SPEECH_COMPATIBLE_PRESETS.map(item=>({value:item.id,label:item.label}))]}
        onChange={id=>{
          const item=SPEECH_COMPATIBLE_PRESETS.find(item=>item.id===id)
          if(!item)return
          setVoiceMode('');setSample(item.sample)
          patch({endpoint:item.endpoint,model:item.model,voice:item.voice,path:'audio/speech',speed:1,profileVoiceId:''})
        }}/>
    </div>}
    <label>Base URL<input type="url" aria-label="语音 Base URL" placeholder={official?ELEVENLABS_ENDPOINT:'https://example.com/v1'} autoCapitalize="none" spellCheck={false}
      disabled={busy} value={settings.endpoint||''} onChange={e=>patch({endpoint:e.target.value})}/></label>
    <div className="settings-form-row">
      <label htmlFor={apiKeyInputId}>API Key</label>
      <div className="media-model-entry speech-key-entry">
        <MaskedInput id={apiKeyInputId} aria-label={official?'ElevenLabs API Key':'语音 API Key'}
          disabled={busy} value={key} onChange={e=>{pasteEpoch.current++;replaceKey(e.target.value)}}/>
        <button type="button" aria-label="粘贴语音 API Key" disabled={busy} onClick={()=>void pasteKey()}>粘贴</button>
      </div>
    </div></>
    :<div className="settings-form-row"><span>供应商</span>
      <SoftSelect ariaLabel="供应商" disabled={busy} value={settings.vendor} onChange={value=>{setVoiceMode('');patch({vendor:value,model:'',profileVoiceId:''})}}
        options={[{value:'',label:'请选择'},...vendors.filter(speechVendorUsable).map(v=>({value:v.id,label:v.name}))]}/>
    </div>}
    {!official&&<div className="settings-form-row">
      <label htmlFor={modelInputId}>模型</label>
      <div className="media-model-entry">
        <input id={modelInputId} placeholder="输入或选择模型" disabled={busy} value={settings.model} onChange={e=>patch({model:e.target.value})}/>
        {models.length>0&&<SoftSelect className="media-model-options" ariaLabel="选择模型" disabled={busy} value={settings.model} onChange={model=>patch({model})} options={models}/>}
      </div>
    </div>}
    <div className="settings-form-row"><span>语音音色</span>
      <SoftSelect ariaLabel="语音音色" disabled={busy} value={voiceSelection} onChange={value=>{setVoiceMode(value==='custom'?'custom':'');if(value.startsWith('preset:'))chooseVoice(value.slice(7))}}
        options={[...presets.map(p=>({value:'preset:'+p.voiceId,label:p.name+' · '+p.voiceId})),{value:'custom',label:'自定义 Voice ID'}]}/>
    </div>
    {voiceSelection==='custom'&&<label>Voice ID<input type="text" aria-label="语音 ID（Voice ID）" disabled={busy} value={voice} onChange={e=>chooseVoice(e.target.value)}
      maxLength={256} spellCheck={false} autoComplete="off" autoCapitalize="none"/></label>}
    {official?<div className="settings-form-row"><span>语音模型</span>
        <SoftSelect ariaLabel="ElevenLabs 语音模型" disabled={busy} value={settings.elevenLabs.model}
          onChange={value=>{const model=ELEVENLABS_MODELS.find(item=>item===value)||DEFAULT_ELEVENLABS_MODEL;patch({elevenLabs:{...settings.elevenLabs,model}})}}
          options={[{value:'eleven_v4',label:'Eleven v4'},{value:'eleven_v3',label:'Eleven v3'},{value:'eleven_flash_v2_5',label:'Flash v2.5（默认）'},{value:'eleven_multilingual_v2',label:'Multilingual v2'}]}/></div>:null}
    {(official&&!elevenLabsSupportsSpeed(settings.elevenLabs.model)||settings.model==='canopylabs/orpheus-v1-english')?<p className="settings-inline-note">当前模型使用原生语速。</p>:<div className="settings-form-row"><span>语速</span>
      <SoftSelect ariaLabel="语速" disabled={busy} value={String(settings.speed??1)} onChange={value=>patch({speed:Number(value)})}
        options={(official?[.75,.85,1,1.1,1.2]:[.75,.85,1,1.1,1.2,1.35,1.5]).map(value=>({value:String(value),label:value.toFixed(2)+'×'}))}/>
    </div>}
    <label><span>过滤动作/括号描写</span>
      <input type="checkbox" className="ui-switch" disabled={busy} checked={settings.filterDirections!==false} onChange={e=>patch({filterDirections:e.target.checked})}/>
    </label>
    <div className="media-settings-actions speech-settings-actions">
      <button type="button" disabled={busy} onClick={()=>{try{save()}catch(error){setNotice(recordFailure(error instanceof Error&&error.name!=='QuotaExceededError'?error.message:'语音配置未保存，请检查存储空间','语音'))}}}>保存配置</button>
      <button type="button" disabled={busy||!sample.trim()} onClick={()=>void testVoice()}>试听测试</button>
      {busy&&<button type="button" onClick={()=>active.current?.abort()}>停止等待</button>}
    </div>
    {notice&&<p className="media-settings-notice" role="status">{notice}</p>}
    {result&&<div className="speech-preview"><VoiceMessage src={result} autoPlay/></div>}
    <details className="settings-form-details speech-voice-presets">
      <summary><span className="qj-disclosure-label">自定义音色预设</span><QjChevron/></summary>
      <p className="settings-inline-note">录入当前接口的音色，保存后可在助手设置中选用。</p>
      {savedPresets.map(item=><div className="speech-preset-row" key={item.voiceId}>
        <span>{item.name} · {item.voiceId}</span><button type="button" disabled={busy} aria-label={'删除音色预设 '+item.name} onClick={()=>patch({voicePresets:(settings.voicePresets||[]).filter(p=>p!==item)})}>删除</button>
      </div>)}
      <label>预设名称<input aria-label="音色预设名称" value={presetName} maxLength={48} onChange={e=>setPresetName(e.target.value)}/></label>
      <label>Voice ID<input aria-label="预设 Voice ID" value={presetId} maxLength={256} onChange={e=>setPresetId(e.target.value)}/></label>
      <div className="media-settings-actions"><button type="button" disabled={busy||!presetName.trim()||!presetId.trim()||(!independent&&!vendor)||(settings.voicePresets||[]).length>=80}
        onClick={()=>{
          const voiceId=presetId.trim()
          if(official&&!/^[A-Za-z0-9_-]{1,128}$/u.test(voiceId)){setNotice(recordFailure('请输入正确的 ElevenLabs Voice ID','语音'));return}
          patch({voicePresets:[...(settings.voicePresets||[]).filter(p=>p.scope!==presetScope||p.voiceId!==voiceId),{name:presetName.trim(),voiceId,scope:presetScope}]})
          setPresetName('');setPresetId('')
        }}>添加预设</button></div>
    </details>
    <details className="settings-form-details speech-settings-advanced">
      <summary><span className="qj-disclosure-label">高级选项</span><QjChevron/></summary>
      {!official&&<label>接口路径<input value={settings.path} disabled={busy} onChange={e=>patch({path:e.target.value})}/></label>}
      {official&&['eleven_v3','eleven_v4'].includes(settings.elevenLabs.model)&&<button type="button" disabled={busy} onClick={()=>setSample('[singing] 星光落下来，晚风轻轻摇。')}>填入唱歌试听词</button>}
      <ExpandableTextarea fieldLabel="试听文本" fieldClassName="settings-form-row settings-form-stacked" disabled={busy} rows={2} maxLength={500} value={sample} onChange={e=>setSample(e.target.value)}/>
    </details>
  </section>
}
