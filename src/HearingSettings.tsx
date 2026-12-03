import {useState} from 'react'
import {SoftSelect} from './SoftSelect'
import {type Vendor} from './vendors.mjs'

const DEFAULT_PATH='audio/transcriptions'
const hearingKey=(person:string)=>'ai-home.hearing.'+person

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
    path:!legacyUnderstanding&&typeof saved.path==='string'&&saved.path.trim()?saved.path:DEFAULT_PATH,
  }
}

export function HearingSettings({vendors,person}:{vendors:Vendor[];person:string}){
  const available=vendors.filter(v=>v.enabled!==false&&!v.subscription&&!v.subscriptionAccountId&&!v.subscriptionChannel)
  const [cfg,setCfg]=useState(()=>initialConfig(person))
  const [notice,setNotice]=useState('')
  const selected=available.some(v=>v.id===cfg.vendor)
  function patch(value:Partial<typeof cfg>){
    setCfg(current=>({...current,...value}))
    setNotice('')
  }
  function save(event:React.FormEvent<HTMLFormElement>){
    event.preventDefault()
    if(!selected||!cfg.model.trim()||!cfg.path.trim()){
      setNotice('请选择供应商并填写模型和接口路径')
      return
    }
    const value={vendor:cfg.vendor,model:cfg.model.trim(),path:cfg.path.trim(),mode:'transcribe'}
    try{
      localStorage.setItem(hearingKey(person),JSON.stringify({...savedConfig(person),...value}))
      setCfg(value)
      setNotice('配置已保存')
    }catch{setNotice('保存失败，请重试')}
  }
  return <form className="settings-form hearing-settings" aria-label="听觉设置" onSubmit={save}>
    <header className="settings-form-heading"><h2>听觉设置</h2><p>当前助手用此配置识别聊天语音和电话。录音会发给你选定的识别供应商。</p></header>
    <div className="settings-form-row"><span>供应商</span><SoftSelect ariaLabel="听觉供应商" value={selected?cfg.vendor:''} onChange={vendor=>patch({vendor})}
      options={[{value:'',label:'请选择'},...available.map(v=>({value:v.id,label:v.name}))]}/></div>
    <label>模型<input value={cfg.model} onChange={e=>patch({model:e.target.value})} placeholder="whisper-1"/></label>
    <label>接口路径<input value={cfg.path} onChange={e=>patch({path:e.target.value})} placeholder={DEFAULT_PATH}/></label>
    <button type="submit">保存配置</button>
    {notice&&<p role="status">{notice}</p>}
  </form>
}
