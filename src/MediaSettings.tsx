import {useEffect,useId,useRef,useState} from 'react'
import {directModelFetch} from './nativeSystem.mjs'
import {apiFetch} from './apiBase.mjs'
import type {SubscriptionAccount} from './subscriptionChannels.mjs'
import {modelListUrl,orderedKeys,type Vendor} from './vendors.mjs'
import {SoftSelect} from './SoftSelect'
import {DEFAULT_ELEVENLABS_MODEL,ELEVENLABS_MODELS,readElevenLabsKey,readSpeechSettings,saveSpeechSettings,synthesizeConfiguredSpeech,type SpeechSettings} from './speechProtocol.mjs'
import {VoiceMessage} from './VoiceMessage'
import './MediaSpeechSettings.css'

const modes={image:['生图','images/generations'],video:['视频','videos'],audio:['语音','audio/speech']} as const
type Mode=keyof typeof modes
type VisualMode=Exclude<Mode,'audio'>
type Config={vendor:string;model:string;path:string;videoFormat:"multipart"|"json";source?:"api"|"subscription";subscriptionId?:string}
function load(mode:VisualMode):Config {
  const defaults:Config={videoFormat:'multipart',vendor:'',model:'',path:modes[mode][1]}
  try{return {...defaults,...JSON.parse(localStorage.getItem('ai-home.media.'+mode)||'{}')}}catch{return defaults}
}
export function MediaSettings({vendors,fixedMode,subscriptions=[],onImageGenerated,initialPrompt='',generationSignal=0}:{vendors:Vendor[];fixedMode?:Mode;subscriptions?:SubscriptionAccount[];initialPrompt?:string;generationSignal?:number;onImageGenerated?:(prompt:string,base64:string,account?:SubscriptionAccount)=>Promise<void>}) {
  const [mode,setMode]=useState<Mode>(fixedMode||'image')
  const compatible=vendors.filter(v=>v.enabled!==false&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  return <section>{!fixedMode&&(Object.keys(modes) as Mode[]).map(k=><button key={k} aria-pressed={mode===k} onClick={()=>setMode(k)}>{modes[k][0]}</button>)}
    {mode==='audio'?<SpeechSettingsForm key={mode} vendors={compatible}/>:<MediaForm key={mode} mode={mode} vendors={compatible} allVendors={vendors} subscriptions={subscriptions} onImageGenerated={onImageGenerated} initialPrompt={initialPrompt} generationSignal={generationSignal}/>}</section>
}
function MediaForm({mode,vendors,allVendors,subscriptions,onImageGenerated,initialPrompt,generationSignal}:{mode:VisualMode;vendors:Vendor[];allVendors:Vendor[];subscriptions:SubscriptionAccount[];initialPrompt:string;generationSignal:number;onImageGenerated?:(prompt:string,base64:string,account?:SubscriptionAccount)=>Promise<void>}) {
  const [cfg,setCfg]=useState(()=>load(mode)),[prompt,setPrompt]=useState(initialPrompt),[notice,setNotice]=useState(''),[result,setResult]=useState(''),[busy,setBusy]=useState(false)
  const active=useRef<AbortController|null>(null)
  useEffect(()=>setPrompt(initialPrompt),[initialPrompt])
  const lastSignal=useRef(0)
  useEffect(()=>{if(generationSignal!==lastSignal.current){lastSignal.current=generationSignal;void generate(initialPrompt)}},[generationSignal])
  useEffect(()=>()=>active.current?.abort(),[])
  useEffect(()=>()=>{if(result.startsWith('blob:'))URL.revokeObjectURL(result)},[result])
  const vendor=vendors.find(v=>v.id===cfg.vendor)
  const modelInputId=useId()
  const modelOptions=(vendor?.models||[]).map(({id})=>({value:id,label:id}))
  const accounts=subscriptions.filter(a=>a.channelId==='gpt'&&a.loggedIn)
  const subscription=accounts.find(a=>a.id===cfg.subscriptionId)
  function save(){localStorage.setItem('ai-home.media.'+mode,JSON.stringify(cfg))}
  async function generate(text=prompt){
    if(active.current)return
    const controller=new AbortController()
    active.current=controller
    const timer=setTimeout(()=>controller.abort(),600000)
    setBusy(true);setResult('');setNotice('正在生成…')
    try{
      if(mode==='image'&&cfg.source==='subscription'){
        if(!subscription)throw Error('请先选择已登录的 GPT 订阅账号')
        const subVendor=allVendors.find(v=>v.id===subscription.vendorId&&v.enabled!==false)
        const token=subVendor?.keys.find(k=>k.id===subscription.vendorKeyId)?.value
        if(!token)throw Error('订阅凭据不可用，请重新登录')
        save()
        const response=await apiFetch('/api/subscription/codex-image',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,accountId:subscription.accountId||'',model:'gpt-image-2',prompt:text}),signal:controller.signal})
        const data=await response.json().catch(()=>({}))
        controller.signal.throwIfAborted()
        if(!response.ok)throw Error(data.error||'订阅生图失败')
        const image=data?.data?.[0]?.b64_json
        if(typeof image!=='string'||!image)throw Error('订阅接口未返回图片')
        setResult('data:image/png;base64,'+image)
        if(onImageGenerated){try{await onImageGenerated(text,image,subscription)}catch(error){setNotice('图片已生成，但保存到会话失败：'+(error instanceof Error?error.message:'请检查存储'));return}}
        setNotice(onImageGenerated?'图片已保存到当前会话':'已收到生成结果')
        return
      }
      if(!vendor||!cfg.model.trim()||!text.trim())throw Error('请选择供应商并填写模型和内容')
      const base=new URL('./',modelListUrl({...vendor,modelsPath:''}))
      const url=new URL(cfg.path,base)
      if(!['http:','https:'].includes(base.protocol)||url.origin!==base.origin)throw Error('接口路径必须属于所选供应商')
      const key=orderedKeys(vendor.keys).find(k=>k.value)?.value
      if(!key)throw Error('请先在供应商设置中保存 API Key')
      save()
      async function request(address:string,body?:object){
        const multipart=body&&mode==='video'&&cfg.videoFormat==='multipart'
        const boundary='qijian-'+crypto.randomUUID()
        const payload=multipart?Object.entries(body).map(([name,value])=>
          '--'+boundary+'\r\nContent-Disposition: form-data; name="'+name+'"\r\n\r\n'+value+'\r\n'
        ).join('')+'--'+boundary+'--\r\n':body?JSON.stringify(body):undefined
        const contentType=multipart?'multipart/form-data; boundary='+boundary:'application/json'
        const response=await directModelFetch(address,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+key,...(body?{'Content-Type':contentType}:{})},body:payload,signal:controller.signal})
        if(!response.ok)throw Error('供应商返回 HTTP '+response.status)
        return response
      }
      let source=''
      if(mode==='image'){
        const response=await request(url.href,{model:cfg.model,prompt:text})
        const item=(await response.json()).data?.[0]
        source=item?.b64_json?'data:image/png;base64,'+item.b64_json:item?.url
        if(!source||!(/^(https?:\/\/|data:image\/png;base64,)/i.test(source)))throw Error('接口没有返回可显示的图片')
        controller.signal.throwIfAborted()
        if(onImageGenerated){setResult(source);if(!item?.b64_json){setNotice('图片已生成，但接口仅返回临时链接，无法可靠保存到聊天');return};try{await onImageGenerated(text,item.b64_json)}catch(error){setNotice('图片已生成，但保存到会话失败：'+(error instanceof Error?error.message:'请检查存储'));return}}
      }else{
        const response=await request(url.href,{model:cfg.model,prompt:text})
        let job=await response.json()
        if(!job.id)throw Error('视频接口没有返回任务编号')
        const jobUrl=new URL(url)
        jobUrl.pathname=jobUrl.pathname.replace(/\/$/,'')+'/'+encodeURIComponent(job.id)
        while(job.status!=='completed'){
          if(['failed','cancelled','canceled','expired'].includes(job.status))throw Error('视频任务未完成：'+job.status)
          setNotice('视频处理中 · '+job.id)
          await new Promise(resolve=>setTimeout(resolve,3000))
          controller.signal.throwIfAborted()
          job=await (await request(jobUrl.href)).json()
        }
        jobUrl.pathname+='/content'
        source=URL.createObjectURL(await (await request(jobUrl.href)).blob())
      }
      setResult(source);setNotice('已收到生成结果')
    }catch(e){setNotice(controller.signal.aborted?'已停止等待，供应商任务可能仍在执行':e instanceof Error?e.message:'请求失败')}
    finally{clearTimeout(timer);active.current=null;setBusy(false)}
  }
  if(onImageGenerated) return <div className="qj-image-status" role="status">{busy?'正在生成图片…':notice}{busy&&<button type="button" onClick={()=>active.current?.abort()}>停止等待</button>}</div>
  return <section className="settings-form media-settings" aria-label={modes[mode][0]+"设置"}><header className="settings-form-heading"><h2>{modes[mode][0]}设置</h2></header>
    {mode==='image'&&<div className="settings-form-row"><span>生图来源</span><SoftSelect ariaLabel="生图来源" value={cfg.source||'api'} onChange={value=>setCfg({...cfg,source:value==='subscription'?'subscription':'api'})} options={[{value:'api',label:'API 供应商'},{value:'subscription',label:'GPT 订阅'}]}/></div>}
    {mode==='image'&&cfg.source==='subscription'?<><div className="settings-form-row"><span>订阅账号</span><SoftSelect ariaLabel="生图订阅账号" disabled={busy} value={cfg.subscriptionId||''} onChange={value=>setCfg({...cfg,subscriptionId:value})} options={[{value:'',label:'请选择'},...accounts.map(a=>({value:a.id,label:a.label||'GPT 订阅'}))]}/></div><div className="settings-form-row"><span>模型</span><span>GPT Image 2</span></div></>:<><div className="settings-form-row"><span>供应商</span><SoftSelect ariaLabel="供应商" disabled={busy} value={cfg.vendor} onChange={value=>setCfg({...cfg,vendor:value,model:''})} options={[{value:'',label:'请选择'},...vendors.map(v=>({value:v.id,label:v.name}))]}/></div>
    <div className="settings-form-row">
      <label htmlFor={modelInputId}>模型</label>
      <div className="media-model-entry">
        <input id={modelInputId} placeholder="输入或选择模型" disabled={busy} value={cfg.model} onChange={e=>setCfg({...cfg,model:e.target.value})}/>
        {modelOptions.length>0&&<SoftSelect className="media-model-options" ariaLabel="选择模型" disabled={busy} value={cfg.model} onChange={model=>setCfg({...cfg,model})} options={modelOptions}/>}
      </div>
    </div></>}
    {!(mode==='image'&&cfg.source==='subscription')&&<details className="settings-form-details"><summary>接口设置</summary>{mode==='video'&&<div className="settings-form-row"><span>请求格式</span><SoftSelect ariaLabel="请求格式" value={cfg.videoFormat} onChange={value=>setCfg({...cfg,videoFormat:value==='json'?'json':'multipart'})} options={[{value:'multipart',label:'表单'},{value:'json',label:'JSON'}]}/></div>}<label>接口路径<input value={cfg.path} onChange={e=>setCfg({...cfg,path:e.target.value})}/></label></details>}
    <button onClick={()=>{try{save();setNotice('配置已保存')}catch{setNotice('保存失败')}}}>保存配置</button>
    {mode!=='image'&&<details className="settings-form-details"><summary>试用生成</summary>
    <label className="settings-form-stacked">生成描述<textarea placeholder="描述想要生成的内容" value={prompt} onChange={e=>setPrompt(e.target.value)}/></label>
    <button disabled={busy||!prompt.trim()} onClick={()=>void generate()}>生成视频</button>{busy&&<button onClick={()=>active.current?.abort()}>停止等待</button>}
    </details>}<p role="status">{notice}</p>{result&&(mode==='video'?<video controls src={result}/>:<img src={result} alt="生成结果" style={{maxWidth:'100%'}}/>)}
  </section>
}


const SPEECH_EXAMPLE='你好，这是一段试听语音。'
function SpeechSettingsForm({vendors}:{vendors:Vendor[]}){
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
    <div className="speech-settings-actions">
      <button type="button" disabled={busy} onClick={()=>{try{save();setNotice('配置已保存')}catch{setNotice('保存失败')}}}>保存配置</button>
      <button type="button" disabled={busy||!sample.trim()} onClick={()=>void testVoice()}>试听测试</button>
      {busy&&<button type="button" onClick={()=>active.current?.abort()}>停止等待</button>}
    </div>
    {notice&&<p className="speech-settings-notice" role="status">{notice}</p>}
    {result&&<div className="speech-preview"><VoiceMessage src={result}/></div>}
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
