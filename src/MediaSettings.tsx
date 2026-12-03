import {useEffect,useId,useRef,useState} from 'react'
import {generateConfiguredImage,subscriptionImageAccounts,subscriptionImageChoices} from './chatImage'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import type {Vendor} from './vendors.mjs'
import {SoftSelect} from './SoftSelect'
import {DEFAULT_ELEVENLABS_MODEL,ELEVENLABS_MODELS,readElevenLabsKey,readSpeechSettings,saveSpeechSettings,speechVoiceScope,synthesizeConfiguredSpeech,type SpeechSettings} from './speechProtocol.mjs'
import {VoiceMessage} from './VoiceMessage'
import {AssistantVoiceSettings} from './AssistantVoiceSettings'
import './MediaSpeechSettings.css'

type Config={vendor:string;model:string;path:string;source?:"api"|"subscription";subscriptionId?:string;subscriptionModel?:string}
function loadImageSettings():Config {
  const defaults:Config={vendor:'',model:'',path:'images/generations'}
  try{return {...defaults,...JSON.parse(localStorage.getItem('ai-home.media.image')||'{}')}}catch{return defaults}
}
export function MediaSettings({vendors,fixedMode,subscriptions=[],voiceAssistantId}:{vendors:Vendor[];voiceAssistantId?:string;fixedMode:'image'|'audio';subscriptions?:SubscriptionAccount[]}) {
  const compatible=vendors.filter(v=>v.enabled!==false&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  return fixedMode==='audio'?<SpeechSettingsForm vendors={compatible} voiceAssistantId={voiceAssistantId}/>:<ImageSettingsForm vendors={compatible} allVendors={vendors} subscriptions={subscriptions}/>
}
function ImageSettingsForm({vendors,allVendors,subscriptions}:{vendors:Vendor[];allVendors:Vendor[];subscriptions:SubscriptionAccount[]}) {
  const [cfg,setCfg]=useState(loadImageSettings),[prompt,setPrompt]=useState(''),[notice,setNotice]=useState(''),[result,setResult]=useState(''),[busy,setBusy]=useState(false)
  const active=useRef<AbortController|null>(null)
  useEffect(()=>()=>active.current?.abort(),[])
  const vendor=vendors.find(v=>v.id===cfg.vendor)
  const modelInputId=useId()
  const modelOptions=(vendor?.models||[]).map(({id})=>({value:id,label:id}))
  const accounts=subscriptionImageAccounts({vendors:allVendors,subscriptions})
  const accountId=cfg.subscriptionId||accounts[0]?.id||''
  const imageModels=subscriptionImageChoices(accounts.find(a=>a.id===accountId))
  const imageModel=imageModels.find(id=>id===cfg.subscriptionModel)||imageModels[0]||''
  const effective=cfg.source==='subscription'?{...cfg,subscriptionId:accountId,subscriptionModel:imageModel}:cfg
  function save(){localStorage.setItem('ai-home.media.image',JSON.stringify(effective))}
  async function generate(text=prompt){
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    const timer=setTimeout(()=>controller.abort(),600000)
    setBusy(true);setResult('');setNotice('正在生成…')
    try{
      const result=await generateConfiguredImage(text,{vendors:allVendors,subscriptions},controller.signal,effective)
      save()
      setResult('data:'+result.mime+';base64,'+result.base64);setNotice('已收到生成结果')
    }catch(e){setNotice(controller.signal.aborted?'已停止等待，供应商任务可能仍在执行':e instanceof Error?e.message:'请求失败')}
    finally{clearTimeout(timer);active.current=null;setBusy(false)}
  }

  return <section className="settings-form media-settings" aria-label="生图设置"><header className="settings-form-heading"><h2>生图设置</h2></header>
    <div className="settings-form-row"><span>生图来源</span><SoftSelect ariaLabel="生图来源" value={cfg.source||'api'} onChange={value=>setCfg({...cfg,source:value==='subscription'?'subscription':'api'})} options={[{value:'api',label:'API 供应商'},{value:'subscription',label:'GPT 订阅'}]}/></div>
    {cfg.source==='subscription'?<><div className="settings-form-row"><span>订阅账号</span><SoftSelect ariaLabel="生图订阅账号" disabled={busy} value={accountId} onChange={value=>setCfg({...cfg,subscriptionId:value})} options={[{value:'',label:'自动选用'},...accounts.map(a=>({value:a.id,label:a.identity||a.label||'GPT 订阅'}))]}/></div>
      <div className="settings-form-row"><span>模型</span>{imageModels.length?<SoftSelect ariaLabel="订阅生图模型" value={imageModel} disabled={busy} onChange={value=>setCfg({...cfg,subscriptionModel:value})} options={imageModels.map(value=>({value,label:'GPT Image 2'}))}/>:<small>没有启用的订阅生图模型</small>}</div></>:<><div className="settings-form-row"><span>供应商</span><SoftSelect ariaLabel="供应商" disabled={busy} value={cfg.vendor} onChange={value=>setCfg({...cfg,vendor:value,model:''})} options={[{value:'',label:'请选择'},...vendors.map(v=>({value:v.id,label:v.name}))]}/></div>
    <div className="settings-form-row">
      <label htmlFor={modelInputId}>模型</label>
      <div className="media-model-entry">
        <input id={modelInputId} placeholder="输入或选择模型" disabled={busy} value={cfg.model} onChange={e=>setCfg({...cfg,model:e.target.value})}/>
        {modelOptions.length>0&&<SoftSelect className="media-model-options" ariaLabel="选择模型" disabled={busy} value={cfg.model} onChange={model=>setCfg({...cfg,model})} options={modelOptions}/>}
      </div>
    </div></>}
    {cfg.source!=='subscription'&&<details className="settings-form-details"><summary>接口设置</summary><label>接口路径<input value={cfg.path} onChange={e=>setCfg({...cfg,path:e.target.value})}/></label></details>}
    <div className="media-settings-actions">
      <button type="button" onClick={()=>{try{save();setNotice('配置已保存')}catch{setNotice('保存失败')}}}>保存配置</button>
    </div>
    <details className="settings-form-details"><summary>试用生成</summary>
    <label className="settings-form-stacked">生成描述<textarea placeholder="描述想要生成的内容" value={prompt} onChange={e=>setPrompt(e.target.value)}/></label>
      <div className="media-settings-actions">
        <button type="button" disabled={busy||!prompt.trim()} onClick={()=>void generate()}>生成图片</button>
        {busy&&<button type="button" onClick={()=>active.current?.abort()}>停止等待</button>}
      </div>
    </details>
    {notice&&<p className="media-settings-notice" role="status">{notice}</p>}
    {result&&<img src={result} alt="生成结果" className="media-image-result"/>}
  </section>
}


const SPEECH_EXAMPLE='你好，这是一段试听语音。'
function SpeechSettingsForm({vendors,voiceAssistantId}:{vendors:Vendor[];voiceAssistantId?:string}){
  const [settings,setSettings]=useState(readSpeechSettings)
  const [key,setKey]=useState(readElevenLabsKey)
  const [sample,setSample]=useState(SPEECH_EXAMPLE)
  const [result,setResult]=useState('')
  const [notice,setNotice]=useState('')
  const [busy,setBusy]=useState(false)
  const active=useRef<AbortController|null>(null)
  const modelInputId=useId()
  const official=settings.provider==='elevenlabs'
  const vendor=vendors.find(v=>v.id===settings.vendor)
  const models=(vendor?.models||[]).map(({id})=>({value:id,label:id}))
  const [presetName,setPresetName]=useState('')
  const [presetId,setPresetId]=useState('')
  const presetScope=speechVoiceScope(settings)
  const presets=(settings.voicePresets||[]).filter(item=>item.scope===presetScope)
  const patch=(partial:Partial<SpeechSettings>)=>setSettings(prev=>({...prev,...partial}))
  useEffect(()=>()=>active.current?.abort(),[])
  useEffect(()=>()=>{if(result)URL.revokeObjectURL(result)},[result])

  function save(){
    const persisted=saveSpeechSettings(settings,official?{elevenLabsApiKey:key}:{})
    setSettings(persisted)
  }
  async function testVoice(){
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    const timer=setTimeout(()=>controller.abort(),600000)
    setBusy(true);setResult('');setNotice('正在生成试听…')
    try{
      if(!official&&vendor&&settings.model.trim()&&sample.trim())save()
      const {audio}=await synthesizeConfiguredSpeech({vendors,settings,elevenLabsApiKey:official?key:undefined,text:sample,signal:controller.signal})
      controller.signal.throwIfAborted()
      setResult(URL.createObjectURL(audio))
      setNotice(official?'试听已生成，点按语音条播放。保存配置后可在聊天中使用。':'试听已生成，点按语音条播放。')
    }catch(error){
      setNotice(controller.signal.aborted?'已停止等待，供应商任务可能仍在执行':error instanceof Error?error.message:'试听失败')
    }finally{
      clearTimeout(timer)
      active.current=null
      setBusy(false)
    }
  }

  return <section className="settings-form media-settings speech-settings" aria-label="语音设置">
    <header className="settings-form-heading"><h2>语音设置</h2></header>
    <div className="settings-form-row">
      <span>语音供应商</span>
      <SoftSelect ariaLabel="语音供应商" disabled={busy} value={settings.provider} onChange={value=>{patch({provider:value==='elevenlabs'?'elevenlabs':'compatible'});setResult('');setNotice('')}}
        options={[{value:'compatible',label:'兼容接口（含硅基流动）'},{value:'elevenlabs',label:'ElevenLabs'}]}/>
    </div>
    {official?<><label>
      <span>ElevenLabs API Key</span>
      <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" aria-label="ElevenLabs API Key" disabled={busy} value={key} onChange={e=>setKey(e.target.value)}/>
    </label><label>
      <span>默认 Voice ID</span>
      <input type="text" autoComplete="off" spellCheck={false} autoCapitalize="none" aria-label="默认 Voice ID" disabled={busy} value={settings.elevenLabs.voiceId}
        onChange={e=>setSettings(prev=>({...prev,elevenLabs:{...prev.elevenLabs,voiceId:e.target.value}}))}/>
    </label></>:<>
      <div className="settings-form-row">
        <span>供应商</span>
        <SoftSelect ariaLabel="供应商" disabled={busy} value={settings.vendor} onChange={value=>patch({vendor:value,model:''})}
          options={[{value:'',label:'请选择'},...vendors.map(v=>({value:v.id,label:v.name}))]}/>
      </div>
      <div className="settings-form-row">
        <label htmlFor={modelInputId}>模型</label>
        <div className="media-model-entry">
          <input id={modelInputId} placeholder="输入或选择模型" disabled={busy} value={settings.model} onChange={e=>patch({model:e.target.value})}/>
          {models.length>0&&<SoftSelect className="media-model-options" ariaLabel="选择模型" disabled={busy} value={settings.model}
            onChange={model=>patch({model})} options={models}/>}
        </div>
      </div>
      <label>音色<input value={settings.voice} disabled={busy} onChange={e=>patch({voice:e.target.value})}/></label>
    </>}
    <div className="media-settings-actions speech-settings-actions">
      <button type="button" disabled={busy} onClick={()=>{try{save();setNotice('配置已保存')}catch{setNotice('保存失败')}}}>保存配置</button>
      <button type="button" disabled={busy||!sample.trim()} onClick={()=>void testVoice()}>试听测试</button>
      {busy&&<button type="button" onClick={()=>active.current?.abort()}>停止等待</button>}
    </div>
    {notice&&<p className="media-settings-notice" role="status">{notice}</p>}
    {result&&<div className="speech-preview"><VoiceMessage src={result}/></div>}
    {voiceAssistantId&&<AssistantVoiceSettings assistantId={voiceAssistantId}/>}
    <details className="settings-form-details speech-voice-presets">
      <summary>音色预设</summary>
      <p className="settings-inline-note">录入当前供应商的音色。保存配置后，可在助手设置中选用。</p>
      {presets.map(item=><div className="speech-preset-row" key={item.voiceId}>
        <span>{item.name} · {item.voiceId}</span><button type="button" disabled={busy} aria-label={'删除音色预设 '+item.name} onClick={()=>patch({voicePresets:(settings.voicePresets||[]).filter(p=>p!==item)})}>删除</button>
      </div>)}
      <label>预设名称<input aria-label="音色预设名称" value={presetName} maxLength={48} onChange={e=>setPresetName(e.target.value)}/></label>
      <label>Voice ID<input aria-label="预设 Voice ID" value={presetId} maxLength={256} onChange={e=>setPresetId(e.target.value)}/></label>
      <div className="media-settings-actions"><button type="button" disabled={busy||!presetName.trim()||!presetId.trim()||(!official&&!settings.vendor)||(settings.voicePresets||[]).length>=80}
        onClick={()=>{
          const voiceId=presetId.trim()
          if(official&&!/^[A-Za-z0-9_-]{1,128}$/u.test(voiceId)){setNotice('请输入正确的 ElevenLabs Voice ID');return}
          patch({voicePresets:[...(settings.voicePresets||[]).filter(p=>p.scope!==presetScope||p.voiceId!==voiceId),{name:presetName.trim(),voiceId,scope:presetScope}]})
          setPresetName('');setPresetId('')
        }}>添加预设</button></div>
    </details>
    <details className="settings-form-details speech-settings-advanced">
      <summary>高级选项</summary>
      {official?<div className="settings-form-row"><span>语音模型</span>
        <SoftSelect ariaLabel="ElevenLabs 语音模型" disabled={busy} value={settings.elevenLabs.model}
          onChange={value=>{const model=ELEVENLABS_MODELS.find(item=>item===value) || DEFAULT_ELEVENLABS_MODEL;setSettings(prev=>({...prev,elevenLabs:{...prev.elevenLabs,model}}))}}
          options={[{value:'eleven_flash_v2_5',label:'Flash v2.5（默认）'},{value:'eleven_multilingual_v2',label:'Multilingual v2'}]}/>
      </div>:<label>接口路径<input value={settings.path} disabled={busy} onChange={e=>patch({path:e.target.value})}/></label>}
      <label className="settings-form-stacked">试听文本<textarea disabled={busy} rows={2} value={sample} onChange={e=>setSample(e.target.value)}/></label>
    </details>
  </section>
}
