import { useRef, useState, type ChangeEvent } from 'react'
import { CharacterSettings } from './CharacterSettings'
import { blankCard, type CharacterCard } from './characterCard'
import { blankUserSettings, type UserSettings } from './userSettings.mjs'
import { fileToAvatar, isAvatarDataUrl } from './avatarImage.mjs'
import { IconEdit } from './icons'
import type { AssistantRecord } from './assistantIdentity'

type Person = string

// 助手档案：从助手头像进入，名称直接在这里改，
// 人物设定、用户设定两段；长期/短期记忆已并入独立的记忆面板，不再在这里重复。
export function AssistantProfile(p: any) {
  const person=p.person as Person
  const [tab,setTab]=useState<'人物'|'用户'>('人物')
  // 改名输入用本地草稿：全部删掉时保持空白，让用户接着输入新名字，
  // 不让 displayName 的兜底默认名「蹦」回输入框。空值不写进数据，失焦才恢复显示名。
  // ToolPanel 用 key={person} 挂载，切换助手时草稿随组件重建自动同步，无需 effect 回填。
  const [nameDraft,setNameDraft]=useState(()=>String(p.displayName(person)||''))
  const tabs=[['人物','人物设置'],['用户','用户设置']] as const
  const rename=(value:string)=>{
    setNameDraft(value)
    const name=value.trim()
    if(!name)return
    p.setAssistants((old:AssistantRecord[])=>old.some(a=>a.id===person)?old.map(a=>a.id===person?{...a,name}:a):[...old,{id:person,name}])
    // 角色卡名称跟随显示名即时同步，提示词里的角色名与界面保持一致。
    p.setCharacters((old:Record<Person,CharacterCard>)=>({...old,[person]:{...(old[person]||blankCard(person)),name}}))
  }
  const userValue:UserSettings=p.userSettings?.[person]||blankUserSettings()
  const patchUser=(field:keyof UserSettings,v:string)=>p.setUserSettings((old:Record<Person,UserSettings>)=>({...old,[person]:{...(old[person]||blankUserSettings()),[field]:v}}))
  const card:CharacterCard=p.characters[person]||blankCard(person)
  const [avatarError,setAvatarError]=useState('')
  const fileRef=useRef<HTMLInputElement>(null)
  const changeAvatar=async(e:ChangeEvent<HTMLInputElement>)=>{
    const f=e.target.files?.[0]
    e.target.value=''
    if(!f)return
    setAvatarError('')
    try{
      const data=await fileToAvatar(f)
      p.setCharacters((old:Record<Person,CharacterCard>)=>({...old,[person]:{...(old[person]||blankCard(person)),avatar:data}}))
    }catch(err){setAvatarError(err instanceof Error?err.message:'头像设置失败')}
  }
  const resetAvatar=()=>{
    p.setCharacters((old:Record<Person,CharacterCard>)=>({...old,[person]:{...(old[person]||blankCard(person)),avatar:''}}))
    setAvatarError('')
  }
  return <div className="assistant-profile">
    <div className="ap-head">
      <button type="button" className="ap-avatar ap-avatar-button" title="更换当前助手的头像" aria-label="更换当前助手的头像" onClick={()=>fileRef.current?.click()}><img src={card.avatar||DEFAULT_AVATAR} alt=""/><span className="ap-avatar-pen" aria-hidden="true"><IconEdit size={12}/></span></button>
      <div className="ap-head-text"><input className="ap-name-input" aria-label="助手名称" title="直接改助手名称" maxLength={32} value={nameDraft} onChange={e=>rename(e.target.value)} onBlur={()=>{if(!nameDraft.trim())setNameDraft(String(p.displayName(person)||''))}}/></div>
      <div className="ap-avatar-bar"><button type="button" onClick={()=>fileRef.current?.click()}>更换头像</button>{!!card.avatar&&<button type="button" onClick={resetAvatar}>恢复默认</button>}</div>
    </div>
    <input ref={fileRef} className="ap-avatar-file" hidden type="file" accept="image/*" aria-label="选择助手头像图片" onChange={e=>void changeAvatar(e)}/>
    {avatarError&&<p className="ap-avatar-error" role="alert">{avatarError}</p>}
    <div className="ap-tabs" role="tablist" aria-label="助手档案">{tabs.map(([key,label])=><button type="button" role="tab" aria-selected={tab===key} className={'ap-tab'+(tab===key?' active':'')} key={key} onClick={()=>setTab(key)}>{label}</button>)}</div>
    <div className="ap-body">
      {tab==='人物'&&<CharacterSettings key={person} voiceAssistantId={person} value={card} onSave={(v:CharacterCard)=>p.setCharacters((x:Record<Person,CharacterCard>)=>({...x,[person]:v}))} hideAvatar/>}
      {tab==='用户'&&<UserSettingsEditor value={userValue} onChange={patchUser}/>}
    </div>
  </div>
}

// 用户设置一栏：只作用于当前助手，修改即时保存，聊天时由 buildUserContext 注入 system 提示。
// 输入框一律留白，不再铺「例如：…」的示例文字；我的头像也按助手各存一份。
function UserSettingsEditor({value,onChange}:{value:UserSettings;onChange:(field:keyof UserSettings,v:string)=>void}){
  const fields:[keyof UserSettings,string][]=[
    ['callName','助手怎么称呼你'],
    ['userName','你的名字'],
  ]
  const fileRef=useRef<HTMLInputElement>(null)
  const [avatarError,setAvatarError]=useState('')
  const changeAvatar=async(e:ChangeEvent<HTMLInputElement>)=>{
    const f=e.target.files?.[0]
    e.target.value=''
    if(!f)return
    setAvatarError('')
    try{onChange('avatar',await fileToAvatar(f))}catch(err){setAvatarError(err instanceof Error?err.message:'头像设置失败')}
  }
  return <div id="user-settings-panel" className="user-settings-card">
    <div className="us-avatar-row">
      <button type="button" className="us-avatar" aria-label="更换我的头像" title="更换我的头像" onClick={()=>fileRef.current?.click()}>{isAvatarDataUrl(value.avatar)?<img src={value.avatar} alt=""/>:<span>我</span>}</button>
      <div className="us-avatar-text"><b>我的头像</b><small>只在这个助手的会话里显示</small></div>
      <button type="button" onClick={()=>fileRef.current?.click()}>更改</button>
      {value.avatar&&<button type="button" onClick={()=>onChange('avatar','')}>清除</button>}
    </div>
    <input ref={fileRef} className="ap-avatar-file" hidden type="file" accept="image/*" aria-label="选择我的头像图片" onChange={e=>void changeAvatar(e)}/>
    {avatarError&&<p className="ap-avatar-error" role="alert">{avatarError}</p>}
    {fields.map(([key,label])=><label className="us-field" key={key}>{label}<input aria-label={label} value={value[key]} readOnly={key==='callName'} placeholder={key==='callName'?'助手自己填写':undefined} onChange={e=>onChange(key,e.target.value)}/></label>)}
  </div>
}

const DEFAULT_AVATAR="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='32' fill='%23ded7ee'/%3E%3Ccircle cx='32' cy='25' r='11' fill='%238b7fb8'/%3E%3Cpath d='M10 57c4-12.5 13-19 22-19s18 6.5 22 19z' fill='%238b7fb8'/%3E%3C/svg%3E"
