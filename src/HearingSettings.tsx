import {ExpandableTextarea} from './ExpandableTextarea'
import {recordFailure} from './useFailureNotice'
import {useId,useState} from 'react'
import {HearingRecordingTest} from './HearingRecordingTest'
import {SoftSelect} from './SoftSelect'
import {analyzeAudio,audioAnalysisUrl,normalizeAudioAnalysis,validateAudioAnalysis,DEFAULT_HEARING_PATH,HEARING_PROMPT_MAX,hearingModelPresets,hearingProviderDefaults,hearingUrl,recognizeAudio,validateHearingConfig} from './hearingProtocol.mjs'
import {type Vendor} from './vendors.mjs'
import {centralSet} from './centralWriteGate.mjs'
import {recordMediaUsage,usageSite} from './usageLedger.mjs'

const hearingKey=(person:string)=>'ai-home.hearing.'+person
const LANGUAGES=[
  {value:'',label:'自动检测'},{value:'zh',label:'中文'},{value:'en',label:'英文'},{value:'ja',label:'日文'},
  {value:'ko',label:'韩文'},{value:'fr',label:'法文'},{value:'de',label:'德文'},{value:'es',label:'西班牙语'},
]

function savedConfig(person:string):Record<string,unknown>{
  try{
    const stored=JSON.parse(localStorage.getItem(hearingKey(person))||'{}')
    return stored&&typeof stored==='object'&&!Array.isArray(stored)?stored:{}
  }catch{return {}}
}

function initialConfig(person:string){
  const saved=savedConfig(person)
  const legacyUnderstanding=saved.mode==='understand'
  return {
    vendor:typeof saved.vendor==='string'?saved.vendor:'',
    model:legacyUnderstanding?'':typeof saved.model==='string'?saved.model:'whisper-1',
    path:!legacyUnderstanding&&typeof saved.path==='string'&&saved.path.trim()?saved.path:DEFAULT_HEARING_PATH,
    language:!legacyUnderstanding&&typeof saved.language==='string'?saved.language:'',
    prompt:!legacyUnderstanding&&typeof saved.prompt==='string'?saved.prompt:'',
    audioAnalysis:normalizeAudioAnalysis(saved.audioAnalysis),
  }
}

export function HearingSettings({vendors,person}:{vendors:Vendor[];person:string}){
  return <HearingSettingsForm key={person} vendors={vendors} person={person}/>
}

function HearingSettingsForm({vendors,person}:{vendors:Vendor[];person:string}){
  const available=vendors.filter(v=>v.enabled!==false&&!v.hidden&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  const [cfg,setCfg]=useState(()=>initialConfig(person))
  const [notice,setNotice]=useState('')
  const [testing,setTesting]=useState(false)
  const modelInputId=useId()
  const selected=available.find(v=>v.id===cfg.vendor)
  const presets=hearingModelPresets(selected)
  const analysisVendor=available.find(v=>v.id===cfg.audioAnalysis.vendor)
  const analysisPresets=(analysisVendor?.models||[]).filter(m=>m.selected&&!m.hidden).map(m=>({value:m.id,label:m.name||m.id}))
  const patchAnalysis=(value:Partial<typeof cfg.audioAnalysis>)=>patch({audioAnalysis:{...cfg.audioAnalysis,...value}})
  const languages=LANGUAGES.some(option=>option.value===cfg.language)?LANGUAGES:[...LANGUAGES,{value:cfg.language,label:cfg.language}]
  function patch(value:Partial<typeof cfg>){
    setCfg(current=>({...current,...value}))
    setNotice('')
  }
  function draft(){
    return {...cfg,model:cfg.model.trim(),path:cfg.path.trim(),language:cfg.language.trim(),prompt:cfg.prompt.trim().slice(0,HEARING_PROMPT_MAX),mode:'transcribe' as const}
  }
  function save(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(testing)return
    const value=draft()
    try{
      if(value.audioAnalysis.enabled)validateAudioAnalysis(analysisVendor,value.audioAnalysis)
      if(!value.audioAnalysis.enabled||value.vendor)validateHearingConfig(selected,value)
    }catch(error){
      setNotice(recordFailure(error instanceof Error?error.message:'请检查听觉配置','听觉'))
      return
    }
    // journal 禁写 + 损坏守卫（rescan 82c0 P1-2）：恢复未完成不
    // 落盘拼代；已存配置形状损坏且原文无法保留时不拿新配置覆盖。
    const merged={...savedConfig(person),...value}
    try{
      centralSet(localStorage,hearingKey(person),JSON.stringify(merged),
        {validate:(v:unknown)=>!!v&&typeof v==='object'&&!Array.isArray(v)})
      setCfg(value)
      setNotice('配置已保存')
    }catch(error){
      const code=(error as {code?:string})?.code
      setNotice(recordFailure(code==='CORRUPT_OVERWRITE_BLOCKED'
        ?'已存听觉配置损坏且原文无法保留，未保存以免覆盖；请清理存储空间或从备份恢复'
        :code?.startsWith('RESTORE_')?'备份恢复未结束，听觉配置未保存，请先完成恢复':'保存失败，请重试','听觉'))
    }
  }
  async function runTest(file:File,signal:AbortSignal){
    const config=draft()
    const useAnalysis=config.audioAnalysis.enabled
    const source=useAnalysis?analysisVendor:selected
    if(!source)throw new Error('请选择听觉供应商')
    const model=useAnalysis?config.audioAnalysis.model:config.model
    let result
    try{result=useAnalysis
      ?await analyzeAudio({vendor:source,config:config.audioAnalysis,file,signal})
      :await recognizeAudio({vendor:source,config,file,signal})}
    catch(error){
      try{recordMediaUsage(localStorage,person,{at:new Date().toISOString(),model,vendorId:source.id,vendor:source.name,site:usageSite(source.endpoint),subscription:false,kind:'hearing',ok:false,failed:true,trial:true})}catch{}
      throw error
    }
    try{recordMediaUsage(localStorage,person,{at:new Date().toISOString(),model,vendorId:source.id,vendor:source.name,site:usageSite(source.endpoint),subscription:false,kind:'hearing',ok:true,trial:true,promptTokens:result.usage?.prompt_tokens,completionTokens:result.usage?.completion_tokens})}catch{}
    return result.text
  }
  return <form className="settings-form media-settings hearing-settings" aria-label="听觉设置" onSubmit={save}>
    <header className="settings-form-heading"><h2>听觉设置</h2><p>语音转写与电话沿用已保存的识别配置。下方可另选原始音频理解模型；只处理你主动发送的普通私聊音频（受保护会话不额外外发）。试测使用当前填写的配置。</p></header>
    <div className="settings-form-row"><span>供应商</span><SoftSelect ariaLabel="听觉供应商" value={selected?.id||''} disabled={testing} onChange={vendor=>{
        const configured=available.find(item=>item.id===vendor)
        const defaults=hearingProviderDefaults(configured)
        patch(defaults.model?{vendor,model:defaults.model,path:defaults.path}:{vendor,path:defaults.path})
      }}
      options={[{value:'',label:'请选择'},...available.map(v=>({value:v.id,label:v.name}))]}/></div>
    <div className="settings-form-row">
      <label htmlFor={modelInputId}>识别模型</label>
      <div className="media-model-entry">
        <input id={modelInputId} value={cfg.model} onChange={e=>patch({model:e.target.value})} placeholder="whisper-1" disabled={testing}/>
        {presets.length>0&&<SoftSelect className="media-model-options" ariaLabel="识别模型预设" value={cfg.model} options={presets} disabled={testing} onChange={model=>patch({model})}/>}
      </div>
    </div>
    <label>接口路径<input value={cfg.path} onChange={e=>patch({path:e.target.value})} placeholder={DEFAULT_HEARING_PATH} disabled={testing}/></label>
    {selected&&<p className="media-settings-notice">请求地址：{(()=>{try{return hearingUrl(selected,cfg.path||DEFAULT_HEARING_PATH).href}catch{return '地址无效'}})()}{hearingProviderDefaults(selected).realtime?'（通话时边录边识别）':''}</p>}
    <div className="settings-form-row"><span>识别语言</span><SoftSelect ariaLabel="识别语言" value={cfg.language} options={languages} disabled={testing} onChange={language=>patch({language})}/></div>
    <ExpandableTextarea fieldClassName="settings-form-row settings-form-stacked" fieldLabel="高频词提示" rows={2} value={cfg.prompt} maxLength={HEARING_PROMPT_MAX} onChange={e=>patch({prompt:e.target.value})} placeholder="人名、角色名等，以逗号分隔" disabled={testing}/>
    <label className="settings-form-row"><span>原始音频理解（私聊）</span><input type="checkbox" checked={cfg.audioAnalysis.enabled} disabled={testing} onChange={e=>patchAnalysis({enabled:e.target.checked})}/></label>
    {cfg.audioAnalysis.enabled&&<>
      <p className="media-settings-notice">原音会发送给这里选定的多模态听觉模型，主聊只收到标注过的听觉观察，不是用户原话。支持原生 Gemini 或真正支持 input_audio 的兼容接口。失败才尝试已配转写线路；电话和群聊仍使用转写。上传自己的音频文件可在聊天中播放与分享；不抓取音乐站点。</p>
      <div className="settings-form-row"><span>音频理解供应商</span><SoftSelect ariaLabel="音频理解供应商" value={analysisVendor?.id||''} options={[{value:'',label:'请选择'},...available.filter(v=>!['anthropic','responses'].includes(v.apiProtocol||'')).map(v=>({value:v.id,label:v.name}))]} onChange={vendor=>patchAnalysis({vendor,model:''})} disabled={testing}/></div>
      <div className="settings-form-row"><span>音频理解模型</span><div className="media-model-entry">
        <input aria-label="音频理解模型" value={cfg.audioAnalysis.model} onChange={e=>patchAnalysis({model:e.target.value})} disabled={testing} placeholder="填写支持原音输入的模型"/>
        {!!analysisPresets.length&&<SoftSelect ariaLabel="音频理解模型预设" value={cfg.audioAnalysis.model} options={analysisPresets} onChange={model=>patchAnalysis({model})} disabled={testing}/>}
      </div></div>
      {analysisVendor&&<p className="media-settings-notice">请求地址：{(()=>{try{return audioAnalysisUrl(analysisVendor,cfg.audioAnalysis.model||'model').href}catch{return '地址无效'}})()}</p>}
      <p className="media-settings-notice">启用时下方试测走原始音频理解；关闭草稿开关后可测试原有转写（不保存不改变正式配置）。</p>
    </>}
    <div className="hearing-actions-row">
    <div className="media-settings-actions"><button type="submit" disabled={testing}>保存配置</button></div>
    <HearingRecordingTest
      key={JSON.stringify(cfg)}
      disabled={cfg.audioAnalysis.enabled?(!analysisVendor||!cfg.audioAnalysis.model.trim()):(!selected||!cfg.model.trim()||!cfg.path.trim())}
      runTest={runTest}
      onBusyChange={setTesting}/>
    </div>
    {notice&&<p className="media-settings-notice" role="status">{notice}</p>}
  </form>
}
