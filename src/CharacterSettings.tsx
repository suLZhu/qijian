import { useId, useState, type ChangeEvent } from 'react'
import { readAssistantVoiceId, writeAssistantVoiceId } from './assistantVoice.mjs'
import {assistantVoiceReplyKey,assistantVoiceRepliesEnabled} from './assistantVoiceReplies.mjs'
import './CharacterSettings.css'
export type CharacterCard = {
 name:string; avatar:string; description:string; definition:string; greeting:string;
 language:string; tags:string[]; notes:string; temperature:string;
}
export const blankCard = (name:string):CharacterCard => ({
 name,avatar:'',description:'',definition:'',greeting:'',language:'',tags:[],notes:'',temperature:''
})
type CharacterSettingsProps = {value:CharacterCard;onSave:(v:CharacterCard)=>void;hideAvatar?:boolean;voiceAssistantId?:string}
export function CharacterSettings(props:CharacterSettingsProps){
 return <CharacterEditor key={props.voiceAssistantId} {...props}/>
}

function CharacterEditor({value,onSave,hideAvatar,voiceAssistantId}:CharacterSettingsProps){
 const [draft,setDraft]=useState<CharacterCard>(value)
 const [status,setStatus]=useState('')
 const [voiceId,setVoiceId]=useState(()=>voiceAssistantId?readAssistantVoiceId(voiceAssistantId):'')
 const [voiceReplies,setVoiceReplies]=useState(()=>voiceAssistantId?assistantVoiceRepliesEnabled(voiceAssistantId):true)
 const voiceHintId=useId()
 function set(field:keyof CharacterCard, v:string){setDraft(p=>({...p,[field]:v}));setStatus('')}
 function upload(e:ChangeEvent<HTMLInputElement>){
  const f=e.target.files?.[0];if(!f)return
  if(!f.type.startsWith('image/')){setStatus('请选择图片文件');return}
  if(f.size>350*1024){setStatus('头像请使用小于 350KB 的图片（本地存储限制）');return}
  const reader=new FileReader()
  reader.onload=()=>{set('avatar',String(reader.result));setStatus('头像已选择，记得保存')}
  reader.readAsDataURL(f)
 }
 // 助手名字只有一份（显示名 assistants[].name），角色卡表单不再提供第二个改名框，
 // 保存时沿用外部传入的 name，避免界面叫小禾、提示词里还叫旧编号。
 function save(){
  const name = (value.name || draft.name || '助手').trim()
  try{
   if(voiceAssistantId){
    writeAssistantVoiceId(voiceAssistantId,voiceId)
    localStorage.setItem(assistantVoiceReplyKey(voiceAssistantId),String(voiceReplies))
    setVoiceId(voiceId.trim())
   }
   onSave({...draft,name,avatar:hideAvatar?value.avatar:draft.avatar});setStatus('已保存')
  }catch{setStatus('保存失败，请检查浏览器存储空间')}
 }
 return <div className="character-editor">
  {!hideAvatar&&<div className="character-head"><div className="character-avatar">{draft.avatar?<img src={draft.avatar} alt="角色头像"/>:<span>{draft.name.slice(0,1)||'角'}</span>}</div><label className="avatar-upload">更换头像<input type="file" accept="image/*" onChange={upload}/></label></div>}
  <label className="character-field">描述<textarea rows={3} value={draft.description} onChange={e=>set('description',e.target.value)} placeholder="简短介绍这个角色……"/></label>
  <label className="character-field">角色设定<textarea rows={6} value={draft.definition} onChange={e=>set('definition',e.target.value)} placeholder="角色身份、性格、关系与行为规则……"/></label>
  <label className="character-field">其他内容（语言）<textarea rows={3} value={draft.language} onChange={e=>set('language',e.target.value)} placeholder="语气、遣词、语言风格等……"/></label>
  {voiceAssistantId&&<label className="character-field character-voice-field">
   语音 ID（Voice ID）
   <input type="text" value={voiceId} aria-label="语音 ID（Voice ID）" aria-describedby={voiceHintId}
    spellCheck={false} autoComplete="off" autoCapitalize="none" onChange={e=>{setVoiceId(e.target.value);setStatus('')}}/>
   <small id={voiceHintId}>留空时使用全局语音音色。</small>
  </label>}
  {voiceAssistantId&&<label className="settings-form-switch"><input type="checkbox" checked={voiceReplies} onChange={e=>{setVoiceReplies(e.target.checked);setStatus('')}}/>允许助手选择语音回复</label>}
  <div className="character-actions"><button type="button" onClick={()=>{setDraft({...value,avatar:hideAvatar?value.avatar:draft.avatar});if(voiceAssistantId){setVoiceId(readAssistantVoiceId(voiceAssistantId));setVoiceReplies(assistantVoiceRepliesEnabled(voiceAssistantId))};setStatus('已撤销未保存的更改')}}>取消</button><button type="button" onClick={save}>保存</button></div>
  {status&&<p className="character-status" role="status">{status}</p>}
 </div>
}
