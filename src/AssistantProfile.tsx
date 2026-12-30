import { useRef, useState, type ChangeEvent } from 'react'
import {useFailureNotice} from './useFailureNotice'
import { CharacterSettings } from './CharacterSettings'
import { blankCard, type CharacterCard } from './characterCard'
import { blankUserSettings, type UserSettings } from './userSettings.mjs'
import { fileToAvatar, isAvatarDataUrl } from './avatarImage.mjs'
import type { AssistantRecord } from './assistantIdentity'

type Person = string

// 助手档案：人物设置 + 我的头像。旧「用户」页签已撤——称呼/名字/代词
// 唯一源是身份卡（设置→记忆），这里只留头像这个兼容层字段。
export function AssistantProfile(p: any) {
  const person=p.person as Person
  const [nameDraft,setNameDraft]=useState(()=>String(p.displayName(person)||''))
  const rename=(value:string)=>{
    setNameDraft(value)
    const name=value.trim()
    if(!name)return
    p.setAssistants((old:AssistantRecord[])=>old.some(a=>a.id===person)?old.map(a=>a.id===person?{...a,name}:a):[...old,{id:person,name}])
    p.setCharacters((old:Record<Person,CharacterCard>)=>({...old,[person]:{...(old[person]||blankCard(person)),name}}))
  }
  const userValue:UserSettings=p.userSettings?.[person]||blankUserSettings()
  const patchAvatar=(v:string)=>p.setUserSettings((old:Record<Person,UserSettings>)=>({...old,[person]:{avatar:v}}))
  const card:CharacterCard=p.characters[person]||blankCard(person)
  const [avatarError,setAvatarError]=useFailureNotice('助手头像')
  const [userAvatarError,setUserAvatarError]=useFailureNotice('我的头像')
  const fileRef=useRef<HTMLInputElement>(null)
  const userFileRef=useRef<HTMLInputElement>(null)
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
  const changeUserAvatar=async(e:ChangeEvent<HTMLInputElement>)=>{
    const f=e.target.files?.[0]
    e.target.value=''
    if(!f)return
    setUserAvatarError('')
    try{patchAvatar(await fileToAvatar(f))}catch(err){setUserAvatarError(err instanceof Error?err.message:'头像设置失败')}
  }
  const resetAvatar=()=>{
    p.setCharacters((old:Record<Person,CharacterCard>)=>({...old,[person]:{...(old[person]||blankCard(person)),avatar:''}}))
    setAvatarError('')
  }
  return <div className="assistant-profile">
    <div className="ap-head">
      <button type="button" className="ap-avatar ap-avatar-button" title="更换当前助手的头像" aria-label="更换当前助手的头像" onClick={()=>fileRef.current?.click()}><img src={card.avatar||DEFAULT_AVATAR} alt=""/></button>
      <div className="ap-head-text"><input className="ap-name-input" aria-label="助手名称" title="直接改助手名称" maxLength={32} value={nameDraft} onChange={e=>rename(e.target.value)} onBlur={()=>{if(!nameDraft.trim())setNameDraft(String(p.displayName(person)||''))}}/></div>
      <div className="ap-avatar-bar"><button type="button" onClick={()=>fileRef.current?.click()}>更换头像</button>{!!card.avatar&&<button type="button" onClick={resetAvatar}>恢复默认</button>}</div>
    </div>
    <input ref={fileRef} className="ap-avatar-file" hidden type="file" accept="image/*" aria-label="选择助手头像图片" onChange={e=>void changeAvatar(e)}/>
    {avatarError&&<p className="ap-avatar-error" role="alert">{avatarError}</p>}
    <div className="ap-body">
      <CharacterSettings key={person} voiceAssistantId={person} value={card} onSave={(v:CharacterCard)=>p.setCharacters((x:Record<Person,CharacterCard>)=>({...x,[person]:v}))} hideAvatar/>
      <div className="user-settings-card">
        <div className="us-avatar-row">
          <button type="button" className="us-avatar" aria-label="更换我的头像" title="更换我的头像" onClick={()=>userFileRef.current?.click()}>{isAvatarDataUrl(userValue.avatar)?<img src={userValue.avatar} alt=""/>:<span>我</span>}</button>
          <div className="us-avatar-text"><b>我的头像</b><small>只在这个助手的会话里显示；称呼在设置→记忆的身份卡里改</small></div>
          <button type="button" onClick={()=>userFileRef.current?.click()}>更改</button>
          {userValue.avatar&&<button type="button" onClick={()=>patchAvatar('')}>清除</button>}
        </div>
        <input ref={userFileRef} className="ap-avatar-file" hidden type="file" accept="image/*" aria-label="选择我的头像图片" onChange={e=>void changeUserAvatar(e)}/>
        {userAvatarError&&<p className="ap-avatar-error" role="alert">{userAvatarError}</p>}
      </div>
    </div>
  </div>
}

const DEFAULT_AVATAR="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Ccircle cx='32' cy='32' r='32' fill='%23ded7ee'/%3E%3Ccircle cx='32' cy='25' r='11' fill='%238b7fb8'/%3E%3Cpath d='M10 57c4-12.5 13-19 22-19s18 6.5 22 19z' fill='%238b7fb8'/%3E%3C/svg%3E"
