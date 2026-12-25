import {useState} from 'react'
import {normalizeIdentityCard,setIdentityField,revertIdentityField,decideProposal,normalizeMemoryState,unresolvedOp,addNote,cleanupRecord,restoreRecord} from './memoryCore.mjs'
import {centralSet} from './centralWriteGate.mjs'
import {ExpandableTextarea} from './ExpandableTextarea'
export const IDENTITY_KEY='ai-home.identityCard'
export const coreKey=(person:string)=>'ai-home.memoryCore.'+person
export function readIdentityCard(){try{return normalizeIdentityCard(JSON.parse(localStorage.getItem(IDENTITY_KEY)||'null'))}catch{return normalizeIdentityCard(null)}}
export function saveIdentityCard(card:any){centralSet(localStorage,IDENTITY_KEY,JSON.stringify(card))}
export function readCoreState(person:string){try{return normalizeMemoryState(JSON.parse(localStorage.getItem(coreKey(person))||'null'))}catch{return normalizeMemoryState(null)}}
export function saveCoreState(person:string,state:any){centralSet(localStorage,coreKey(person),JSON.stringify(state))}
const FIELDS:[string,string][]=[['callName','称呼'],['name','名字'],['pronoun','代词'],['identity','身份'],['relationship','关系'],['preferences','偏好与忌讳'],['principles','相处原则'],['notes','其他']]
export function MemoryCorePanel({person}:{person:string}){
  const [card,setCard]=useState<any>(()=>readIdentityCard())
  const [state,setState]=useState<any>(()=>readCoreState(person))
  const [note,setNote]=useState('');const [open,setOpen]=useState('')
  const updCard=(c:any)=>{setCard(c);saveIdentityCard(c)}
  const updState=(s:any)=>{setState(s);saveCoreState(person,s)}
  return <div className="memory-core-panel">
    <section aria-label="未解决清单"><h3>未解决清单</h3>
      {state.unresolved.filter((u:any)=>u.status==='open').map((u:any)=><p key={u.id}>{u.text} <button type="button" onClick={()=>updState(unresolvedOp(state,{action:'close',id:u.id}).state)}>划掉</button></p>)}
      {!state.unresolved.some((u:any)=>u.status==='open')&&<p>没有悬着的事。</p>}
      <input value={open} onChange={e=>setOpen(e.target.value)} placeholder="记一件没完的事"/>
      <button type="button" onClick={()=>{if(open.trim()){updState(unresolvedOp(state,{action:'add',text:open}).state);setOpen('')}}}>记下</button>
    </section>
    <section aria-label="身份卡"><h3>身份卡</h3>
      {FIELDS.map(([f,label])=><label key={f}>{label}<input defaultValue={card.fields[f]} onBlur={e=>updCard(setIdentityField(card,f,e.target.value).card)}/></label>)}
      {card.bannedCallNames.length>0&&<p>禁用称呼：{card.bannedCallNames.join('、')}</p>}
      <button type="button" onClick={()=>updCard(revertIdentityField(card,'callName').card)}>称呼回滚到上一个</button>
      {card.proposals.filter((p:any)=>p.status==='pending').map((p:any)=><p key={p.id}>助手提议{p.field}改为「{p.value}」
        <button type="button" onClick={()=>updCard(decideProposal(card,p.id,true).card)}>确认</button>
        <button type="button" onClick={()=>updCard(decideProposal(card,p.id,false).card)}>不用</button></p>)}
    </section>
    <section aria-label="留便条"><h3>留便条</h3>
      <ExpandableTextarea value={note} onChange={e=>setNote(e.target.value)} placeholder="记错了？写便条，他判断改不改并回话"/>
      <button type="button" onClick={()=>{if(note.trim()){updState(addNote(state,{text:note}).state);setNote('')}}}>留便条</button>
      {state.notes.slice(-5).map((n:any)=><p key={n.id}>{n.text}{n.reply?` —— ${n.reply}`:'（未回）'}</p>)}
    </section>
    <section aria-label="回收站"><h3>回收站</h3>
      {state.records.filter((r:any)=>r.state==='trashed').map((r:any)=><p key={r.id}>{r.text}
        <button type="button" onClick={()=>updState(restoreRecord(state,r.id).state)}>恢复</button>
        <button type="button" onClick={()=>{if(confirm('永久销毁？永不复活。'))updState(cleanupRecord(state,r.id,{destroy:true}).state)}}>永久销毁</button></p>)}
      {!state.records.some((r:any)=>r.state==='trashed')&&<p>回收站是空的。</p>}
    </section>
  </div>
}
