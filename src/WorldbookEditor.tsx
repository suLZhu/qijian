import {ExpandableTextarea} from './ExpandableTextarea'
import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent, type ReactNode } from 'react'
import './WorldbookEditor.css'
import { pushBackHandler } from './backStack.mjs'
import { ASSISTANT_IDS, toAssistantId } from './assistantIdentity'
import { SoftSelect } from './SoftSelect'
import { confirmDialog, alertDialog } from './uiDialog'
import { extractDocumentText, MAX_DOCUMENT_BYTES, MAX_DOCUMENT_TEXT_CHARS } from './documentText'
import { documentWorldbookSections, isWorldGroupMuted, setWorldGroupEnabled, worldGroupFields, worldGroupName } from './worldbookGroups.mjs'
import { worldbookPermissionFor, writeWorldbookAiPermission, runWorldbookTool } from './worldbookTools.mjs'
import { IconArrowDown, IconArrowUp, IconChevronRight, IconClose, IconPlus, IconSearch } from './icons'

// 数字输入：允许先把内容删空再输入新数字（输入框里保留空字符串，失焦才落回 0）。
function NumberField({value,onChange,min,max}:{value:number;onChange:(n:number)=>void;min?:number;max?:number}){
 const [text,setText]=useState(String(value))
 const clamp=(n:number)=>Math.min(max??9999,Math.max(min??0,n))
 return <input type="number" min={min} max={max} value={text}
  onChange={e=>{const t=e.target.value;setText(t);if(t.trim()===''||t==='-')return;const n=Number(t);if(Number.isFinite(n))onChange(clamp(n))}}
  onBlur={()=>{if(text.trim()===''||text==='-'){const n=min??0;onChange(n);setText(String(n))}}}/>
}
// Keep dropdown controls out of implicit HTML labels: a label can forward
// a click to the trigger after React unmounts the selected option.
function InjectionField({name,children}:{name:string;children:ReactNode}){
 return <div className="world-injection-field"><span>{name}</span>{children}</div>
}
export type Person = string
export type WorldEntry = {
  groupName?: string; groupMuted?: boolean
  category?: string; aiManaged?: boolean; locked?: boolean; aiAccess?: string
  version?: number; updatedAt?: string; archivedAt?: string; history?: any[]
  id: string; title: string; keywords: string; content: string; enabled: boolean; always: boolean
  boundCharacters: Person[]; useRegex: boolean; caseSensitive: boolean; scanDepth: number
  sticky: number; cooldown: number; delay: number; target: 'system'|'user'|'assistant'; position: 'top'|'tail'|'depth'; depth: number; priority: number
}
const DEFAULT_PEOPLE: Person[] = ASSISTANT_IDS
const defaults = (id:string):WorldEntry => ({id,title:'',keywords:'',content:'',enabled:true,always:false,boundCharacters:[DEFAULT_PEOPLE[0]],useRegex:false,caseSensitive:false,scanDepth:4,sticky:0,cooldown:0,delay:0,target:'system',position:'tail',depth:4,priority:0})
function normalize(raw:any, fallbackPerson:Person, people:Person[]):WorldEntry {
 const d=defaults(String(raw?.id||crypto.randomUUID()))
 return {...d,...raw,id:String(raw?.id||d.id),title:String(raw?.title||raw?.name||''),keywords:Array.isArray(raw?.keywords)?raw.keywords.join(', '):String(raw?.keywords||raw?.key||''),content:String(raw?.content||raw?.entry||''),enabled:raw?.enabled!==false,always:Boolean(raw?.always??raw?.constant),boundCharacters:(Array.isArray(raw?.boundCharacters)?raw.boundCharacters:(raw?.boundCharacter==='both'?[...people]:[raw?.boundCharacter||fallbackPerson])).map((x:unknown)=>toAssistantId(String(x))).filter((x:string)=>!!x) ,useRegex:Boolean(raw?.useRegex??raw?.regex),caseSensitive:Boolean(raw?.caseSensitive),scanDepth:Number.isFinite(Number(raw?.scanDepth))?Math.max(0,Number(raw.scanDepth)):4,sticky:Math.max(0,Number(raw?.sticky)||0),cooldown:Math.max(0,Number(raw?.cooldown)||0),delay:Math.max(0,Number(raw?.delay)||0),target:['system','user','assistant'].includes(raw?.target)?raw.target:'system',position:['top','tail','depth'].includes(raw?.position)?raw.position:'tail',depth:Math.max(0,Number(raw?.depth)||0),priority:Number(raw?.priority)||0}
}
export function WorldbookEditor({entries,onChange,personLabel,people=DEFAULT_PEOPLE,viewedPerson}:{entries:WorldEntry[],onChange:(next:WorldEntry[])=>void,personLabel?:(id:string)=>string,people?:Person[],viewedPerson?:Person}){
 const fallbackPerson=people[0]||DEFAULT_PEOPLE[0]
 const currentPerson=viewedPerson&&people.includes(viewedPerson)?viewedPerson:fallbackPerson
 const label=(id:Person)=>personLabel?personLabel(id):id
 const [editing,setEditing]=useState<string|null>(null), [showForm,setShowForm]=useState(false), [title,setTitle]=useState(''), [keywords,setKeywords]=useState(''), [content,setContent]=useState(''), [triggerMode,setTriggerMode]=useState<'always'|'keywords'|null>(null), [enabled,setEnabled]=useState(true), [query,setQuery]=useState('')
 const [boundCharacters,setBoundCharacters]=useState<Person[]>([fallbackPerson]),[useRegex,setUseRegex]=useState(false),[caseSensitive,setCaseSensitive]=useState(false),[target,setTarget]=useState<WorldEntry['target']>('system'),[position,setPosition]=useState<WorldEntry['position']>('tail'),[depth,setDepth]=useState(4),[priority,setPriority]=useState(0)
 const fileRef=useRef<HTMLInputElement>(null)
 const importRequest=useRef<AbortController|null>(null)
 const [importing,setImporting]=useState(false)
 const [documentDraft,setDocumentDraft]=useState(false)
 const [documentSections,setDocumentSections]=useState<Array<{title:string;content:string;skipped?:boolean}>>([])
 const [sectionIndex,setSectionIndex]=useState(0)
 const [group,setGroup]=useState('')
 const [newGroup,setNewGroup]=useState('')
 const [openGroups,setOpenGroups]=useState<Set<string>>(()=>new Set())
 const [aiPermMode,setAiPermMode]=useState(()=>worldbookPermissionFor(localStorage,currentPerson).mode)
 const [showArchived,setShowArchived]=useState(false)
 useEffect(()=>{setAiPermMode(worldbookPermissionFor(localStorage,currentPerson).mode)},[currentPerson])
 const groupNames=[...new Set(entries.map(e=>worldGroupName(e.groupName)).filter(Boolean))]
 useLayoutEffect(()=>()=>{
   importRequest.current?.abort()
   importRequest.current=null
 },[])
 const entriesRef=useRef(entries)
 useLayoutEffect(()=>{entriesRef.current=entries},[entries])
 const [searchOpen,setSearchOpen]=useState(false)
 const searchId=useId()
 const searchToggle=useRef<HTMLButtonElement>(null)
 const searchInput=useRef<HTMLInputElement>(null)
 const closeSearch=()=>{setQuery('');setSearchOpen(false);searchToggle.current?.focus({preventScroll:true})}
 useLayoutEffect(()=>{if(searchOpen&&!showForm)searchInput.current?.focus({preventScroll:true})},[searchOpen])
 // The search overlay belongs to the list only. The editor draft is independent.
 useLayoutEffect(()=>searchOpen&&!showForm?pushBackHandler(()=>{closeSearch();return true}):undefined,[searchOpen,showForm])
 const openNew=()=>{clear();setBoundCharacters([currentPerson]);setShowForm(true)}
 const closeForm=()=>{clear()}
 const clear=()=>{setDocumentDraft(false);setDocumentSections([]);setSectionIndex(0);setGroup('');setNewGroup('');setShowForm(false);setEditing(null);setTitle('');setKeywords('');setContent('');setTriggerMode(null);setEnabled(true);setBoundCharacters([fallbackPerson]);setUseRegex(false);setCaseSensitive(false);setTarget('system');setPosition('tail');setDepth(4);setPriority(0)}
 useEffect(()=>showForm?pushBackHandler(()=>{clear();return true}):undefined,[showForm])
 const hasKeywords=keywords.split(/[,，、\n]/).some(word=>word.trim())
 const savedGroup=group==='new'?worldGroupName(newGroup):group.slice(6)
 const draftSections=documentSections.map((draft,i)=>i===sectionIndex?{...draft,title,content}:draft)
 const selectedSections=draftSections.filter(draft=>!draft.skipped)
 const canSave=Boolean((documentSections.length
   ?selectedSections.length&&selectedSections.every(section=>section.title.trim()&&section.content.trim())
   :title.trim()&&content.trim())&&
   boundCharacters.length>0&&(group!=='new'||savedGroup)&&(triggerMode==='always'||(triggerMode==='keywords'&&hasKeywords)))
 const save=()=>{
   if(!canSave)return
   const current=entriesRef.current
   const previous=editing?current.find(e=>e.id===editing):undefined
   if(editing&&!previous)return
   const makeEntry=(source:{title:string;content:string}):WorldEntry=>{
     const id=previous?.id||crypto.randomUUID()
     return {...(previous?normalize(previous,fallbackPerson,people):defaults(id)),...worldGroupFields(current,savedGroup),id,
       title:source.title.trim(),keywords:keywords.trim(),content:source.content.trim(),always:triggerMode==='always',
       enabled,boundCharacters,useRegex,caseSensitive,target,position,depth,priority}
   }
   const saved=(documentSections.length?selectedSections:[{title,content}]).map(source=>{
     const entry=makeEntry(source)
     if(!previous)return {...entry,version:1,updatedAt:new Date().toISOString()}
     const at=new Date().toISOString()
     return {...entry,version:(Number(previous.version)||1)+1,updatedAt:at,
       history:[...(Array.isArray(previous.history)?previous.history:[]),
         {at,actor:'user',action:'update',reason:'用户在世界书页编辑',
          fromVersion:Number(previous.version)||1,toVersion:(Number(previous.version)||1)+1,
          before:{title:previous.title,keywords:previous.keywords,content:previous.content,enabled:previous.enabled,always:previous.always,category:previous.category||'',archivedAt:previous.archivedAt||'',version:Number(previous.version)||1},
          after:{title:entry.title,keywords:entry.keywords,content:entry.content,enabled:entry.enabled,always:entry.always,category:entry.category||'',archivedAt:entry.archivedAt||'',version:(Number(previous.version)||1)+1},
          diff:'用户编辑'}].slice(-20)}
   })
   const next=editing?current.map(e=>e.id===editing?saved[0]:e):[...saved,...current]
   entriesRef.current=next
   onChange(next)
   if(savedGroup)setOpenGroups(old=>new Set([...old,savedGroup]))
   clear()
 }
 const edit=(e:WorldEntry)=>{
   setShowForm(true);const x=normalize(e,fallbackPerson,people);setEditing(e.id)
   setGroup(worldGroupName(x.groupName)?'group:'+worldGroupName(x.groupName):'')
   setTitle(x.title);setKeywords(x.keywords);setContent(x.content);setTriggerMode(x.always?'always':'keywords')
   setEnabled(x.enabled);setBoundCharacters(x.boundCharacters.length?x.boundCharacters:[currentPerson]);setUseRegex(x.useRegex);setCaseSensitive(x.caseSensitive)
   setTarget(x.target);setPosition(x.position);setDepth(x.depth);setPriority(x.priority)
 }
 const selectSection=(i:number)=>{
   const next=draftSections[i]
   if(!next)return
   setDocumentSections(draftSections);setSectionIndex(i);setTitle(next.title);setContent(next.content)
 }
 const importFile=async(event:ChangeEvent<HTMLInputElement>)=>{
   const input=event.currentTarget
   const file=input.files?.[0]
   input.value=''
   if(!file||importRequest.current)return
   const request=new AbortController()
   importRequest.current=request
   setImporting(true)
   try{
     if(file.size>MAX_DOCUMENT_BYTES)throw new Error('文件不能超过 12 MB。')
     if(/\.json$/i.test(file.name)){
       const parsed=JSON.parse((await file.text()).replace(/^\uFEFF/,''))
       const list=Array.isArray(parsed)?parsed:Array.isArray(parsed?.entries)?parsed.entries:Array.isArray(parsed?.data)?parsed.data:
         parsed?.entries&&typeof parsed.entries==='object'?Object.values(parsed.entries):null
       if(!list)throw new Error('找不到世界书条目。普通文档可使用 TXT、Markdown、Word 或 PDF。')
       const imported=list.filter((x:any)=>x&&typeof x==='object').map((x:any)=>normalize(x,currentPerson,people))
         .filter((x:WorldEntry)=>x.title.trim()&&x.content.trim()).map((x:WorldEntry)=>({...x,id:crypto.randomUUID()}))
       if(!imported.length)throw new Error('文件里没有可导入的有效条目。')
       if(request.signal.aborted)return
       const names=imported.slice(0,3).map((x:WorldEntry)=>'「'+x.title.replace(/\s+/g,' ').slice(0,35)+'」').join('、')
       if(!await confirmDialog({title:'导入世界书 JSON',message:'将新增 '+imported.length+' 条：'+names+
         (imported.length>3?' 等':'')+'。保留文件里的触发方式、启停和绑定，不覆盖现有条目。',confirmLabel:'确认导入'},request.signal)||request.signal.aborted)return
       const current=entriesRef.current
       const groups=new Map<string,boolean>()
       const additions=imported.map((entry:WorldEntry)=>{
         const name=worldGroupName(entry.groupName)
         if(name&&!groups.has(name))groups.set(name,Boolean(worldGroupFields(current,name,isWorldGroupMuted(entry)).groupMuted))
         return {...entry,groupName:name||undefined,groupMuted:groups.get(name)||undefined}
       })
       const next=[...additions,...current]
       entriesRef.current=next
       onChange(next)
       setQuery('');setSearchOpen(false)
       return
     }
     if(!/\.(txt|md|markdown|docx|pdf)$/i.test(file.name))throw new Error('请选择 TXT、Markdown、Word（.docx）、PDF 或世界书 JSON。')
     const extracted=await extractDocumentText(file)
     if(request.signal.aborted)return
     if(extracted.truncated)throw new Error('正文超过 '+ MAX_DOCUMENT_TEXT_CHARS.toLocaleString()+' 个字符，请拆成多个文件再导入。')
     clear()
     const sections=documentWorldbookSections(extracted.text,file.name,/\.(md|markdown|txt)$/i.test(file.name))
     const [first]=sections
     setTitle(first.title)
     setContent(first.content)
     if(sections.length>1){
       setDocumentSections(sections)
       setGroup('new')
       setNewGroup(worldGroupName(file.name.replace(/\.[^.]+$/,'')))
     }
     setBoundCharacters([currentPerson])
     setShowForm(true)
     setDocumentDraft(true)
     setQuery('');setSearchOpen(false)
   }catch(e){
     if(!request.signal.aborted)void alertDialog('导入失败：'+(e instanceof Error?e.message:'文件格式错误'), '导入失败')
   }finally{
     if(importRequest.current===request){
       importRequest.current=null
       setImporting(false)
     }
   }
 }
 const exportFile=()=>{const blob=new Blob([JSON.stringify({format:'ai-home-worldbook',version:1,entries},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='worldbook.json';a.click();URL.revokeObjectURL(url)}
 const searchText=query.trim().toLocaleLowerCase()
 const visible=entries.map(raw=>normalize(raw,fallbackPerson,people)).filter(e=>(showArchived||!e.archivedAt)&&(!searchText||
   (e.title+' '+e.keywords+' '+e.content+' '+worldGroupName(e.groupName)).toLocaleLowerCase().includes(searchText)))
 const deleting=useRef(new Set<string>())
 const remove=async(id:string)=>{
   if(deleting.current.has(id))return
   deleting.current.add(id)
   try{
     if(await confirmDialog({title:'删除世界书条目',message:'删除这条世界书条目？',confirmLabel:'删除',danger:true})){
       const current=entriesRef.current
       if(current.some(entry=>entry.id===id)){
         const next=current.filter(entry=>entry.id!==id)
         entriesRef.current=next
         onChange(next)
       }
     }
   }finally{deleting.current.delete(id)}
 }

 const renderEntry=(e:WorldEntry)=>{
       const targetLabel=({system:'系统提示词',user:'用户消息',assistant:'助手消息'})[e.target]
       const positionLabel=({top:'顶部',tail:'尾部',depth:'深度 '+e.depth})[e.position]
       return <article className="worldbook-entry-card" key={e.id}>
         <div className="worldbook-card-head">
           <b className="worldbook-card-title" title={e.title}>{e.title}</b>
           <input type="checkbox" checked={e.enabled} aria-label={e.enabled?'停用「'+e.title+'」':'启用「'+e.title+'」'}
             onChange={event=>onChange(entriesRef.current.map(x=>x.id===e.id?{...x,enabled:event.target.checked}:x))}/>
         </div>
         <div className="worldbook-card-meta">
           <span>{e.always?'常驻':'关键词'}</span><span>优先级 {e.priority}</span><span>扫描 {e.scanDepth}</span>
           <span>{targetLabel}</span><span>{positionLabel}</span>
           {e.category&&<span>{e.category}</span>}{e.aiManaged&&<span>AI 自主管理</span>}
           {e.locked&&<span>已锁定</span>}{e.archivedAt&&<span>已归档</span>}
           <span>v{Number(e.version)||1}</span>
         </div>
         <div className="world-actions worldbook-card-actions">
           <button type="button" aria-label={'编辑「'+e.title+'」'} disabled={importing} onClick={()=>edit(e)}>编辑</button>
           <button type="button" aria-label={'复制「'+e.title+'」'} title="复制为停用条目" onClick={()=>{
             const current=entriesRef.current
             const original=current.find(entry=>entry.id===e.id)
             if(!original)return
             const copy={...normalize(original,fallbackPerson,people),id:crypto.randomUUID(),title:e.title+'（副本）',enabled:false}
             const at=current.findIndex(entry=>entry.id===e.id)+1
             const next=[...current.slice(0,at),copy,...current.slice(at)]
             entriesRef.current=next
             onChange(next)
           }}>复制</button>
           <button type="button" aria-label={(e.locked?'解锁「':'锁定「')+e.title+'」'} onClick={()=>{
             const next=entriesRef.current.map(x=>x.id===e.id?{...x,locked:!x.locked}:x)
             entriesRef.current=next;onChange(next)
           }}>{e.locked?'解锁':'锁定'}</button>
           <button type="button" aria-label={'删除「'+e.title+'」'} onClick={()=>void remove(e.id)}>删除</button>
         </div>
         {Array.isArray(e.history)&&e.history.length>0&&<details className="worldbook-history">
           <summary>修改历史（{e.history.length}）</summary>
           {[...e.history].reverse().slice(0,10).map((h:any,i:number)=><div key={i} className="worldbook-history-row">
             <small>{String(h.at||'').slice(0,16).replace('T',' ')} · {h.actor==='user'?'你':label(String(h.actor||''))} · {h.action} · v{h.fromVersion}→v{h.toVersion}{h.reason?' · '+h.reason:''}</small>
             <p>{h.diff}</p>
             {h.before&&<button type="button" onClick={()=>{
               try{
                 const outcome=runWorldbookTool('worldbook_rollback',{id:e.id,toVersion:h.fromVersion,reason:'用户在世界书页撤销'},
                   {entries:entriesRef.current,person:e.boundCharacters[0]||currentPerson,
                    permission:{mode:'auto',scopes:['共享'],entryAccess:{}},actor:'user',confirmed:true})
                 if(outcome.entries){entriesRef.current=outcome.entries as WorldEntry[];onChange(outcome.entries as WorldEntry[])}
               }catch(err){void alertDialog(err instanceof Error?err.message:'回滚失败','回滚失败')}
             }}>撤销到 v{h.fromVersion}</button>}
           </div>)}
         </details>}
       </article>
 }
 return <div className="tool-panel worldbook-panel">
 <div className="worldbook-list-page" hidden={showForm}>
   <div className="worldbook-toolbar" role="group" aria-label="世界书操作">
       <button data-icon-action="" ref={searchToggle} type="button" title={searchOpen?'收起搜索':'搜索世界书'} aria-label={searchOpen?'收起世界书搜索':'搜索世界书'}
         aria-expanded={searchOpen} aria-controls={searchOpen?searchId:undefined}
         onClick={()=>searchOpen?closeSearch():setSearchOpen(true)}><IconSearch size={15}/></button>
       <button data-icon-action="" type="button" className="worldbook-add-btn" title="添加世界书" aria-label="添加世界书" disabled={importing} onClick={openNew}><IconPlus size={15}/></button>
       <button data-icon-action="" type="button" title="导入文档（TXT、Markdown、Word、PDF、JSON）" aria-label="导入文档" disabled={importing} onClick={()=>fileRef.current?.click()}><IconArrowDown size={15}/></button>
       <button data-icon-action="" type="button" title="导出世界书" aria-label="导出世界书" onClick={exportFile}><IconArrowUp size={15}/></button>
       <input ref={fileRef} type="file" accept=".txt,.md,.markdown,.docx,.pdf,.json,text/plain,application/json,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" hidden onChange={importFile}/>
   </div>
   <div className="worldbook-ai-permission">
     <span>{label(currentPerson)} 的世界书自主管理</span>
     <SoftSelect ariaLabel="AI 世界书权限" value={aiPermMode} onChange={value=>{
       setAiPermMode(value)
       const prev=worldbookPermissionFor(localStorage,currentPerson)
       writeWorldbookAiPermission(localStorage,currentPerson,{...prev,mode:value})
     }} options={[
       {value:'auto',label:'授权范围自主'},{value:'confirm',label:'修改需确认'},
       {value:'read',label:'只读'},{value:'off',label:'关闭'}]}/>
     <label><input type="checkbox" checked={showArchived} onChange={e=>setShowArchived(e.target.checked)}/>显示已归档</label>
   </div>
   {importing&&<p className="worldbook-footnote" role="status">正在读取文档…</p>}
   {searchOpen&&<div className="worldbook-search-row" id={searchId}>
     <input ref={searchInput} type="search" className="worldbook-search-input" aria-label="搜索世界书条目"
       placeholder="搜索名称 / 关键词 / 正文…" value={query} onChange={e=>{
         if(!e.target.value){closeSearch();return}
         setQuery(e.target.value)
       }}
       onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeSearch()}}}/>
     <button data-icon-action="" type="button" className="worldbook-search-dismiss" aria-label="清空并收起世界书搜索" title="清空并收起" onClick={closeSearch}><IconClose size={15}/></button>
   </div>}
   <section className="worldbook-list worldbook-catalog" aria-label="世界书条目">
     {!visible.length&&<p className="worldbook-empty" role="status">{searchText?'没有匹配的条目。':'还没有条目。'}</p>}
     {groupNames.filter(name=>visible.some(e=>worldGroupName(e.groupName)===name)).map(name=>{
       const matches=visible.filter(e=>worldGroupName(e.groupName)===name)
       const all=entries.filter(e=>worldGroupName(e.groupName)===name)
       const opened=Boolean(searchText)||openGroups.has(name)
       const groupOn=!isWorldGroupMuted(all[0])
       return <section key={name} className="worldbook-group" aria-label={'分组：'+name}>
         <div className="worldbook-group-head">
           <button type="button" aria-expanded={opened} onClick={()=>{
             if(searchText)return
             setOpenGroups(old=>{const next=new Set(old);if(opened)next.delete(name);else next.add(name);return next})
           }}><IconChevronRight size={13}/><b>{name}</b><small>{matches.length} 条</small></button>
           <input type="checkbox" checked={groupOn} aria-label={(groupOn?'停用分组：':'启用分组：')+name}
             onChange={event=>{const next=setWorldGroupEnabled(entriesRef.current,name,event.target.checked);entriesRef.current=next;onChange(next)}}/>
         </div>
         {opened&&matches.map(renderEntry)}
       </section>
     })}
     {visible.filter(e=>!worldGroupName(e.groupName)).map(renderEntry)}
   </section>
 </div>
 <div className="worldbook-form-page" hidden={!showForm}>
   <div className="worldbook-form-head">
     <button data-icon-action="" type="button" className="worldbook-back" aria-label="关闭表单" onClick={closeForm}><IconClose size={16}/></button><b>{editing?'编辑条目':documentDraft?'预览导入内容':'新增世界书'}</b>
   </div>
   <section className="world-editor">
     <div className="world-editor-grid">
       <div className="world-editor-main">
         {documentDraft&&<small role="status">已提取文字，可先编辑；选好触发方式再保存。{content.length>1800?' 长内容单次注入会截取，建议按主题拆成几条。':''}</small>}
         {documentSections.length>1&&<div className="world-import-sections">
           <InjectionField name={'预览小节 · 已选 '+selectedSections.length+' / '+documentSections.length}>
             <SoftSelect ariaLabel="预览导入小节" value={String(sectionIndex)} onChange={value=>selectSection(Number(value))}
               options={draftSections.map((item,index)=>({value:String(index),label:(index+1)+' · '+(item.title||'未命名')+(item.skipped?'（跳过）':'')}))}/>
           </InjectionField>
           <label><input type="checkbox" checked={!documentSections[sectionIndex].skipped} onChange={event=>{
             setDocumentSections(draftSections.map((item,index)=>index===sectionIndex?{...item,skipped:!event.target.checked}:item))
           }}/>导入本小节</label>
           <small>所选小节将使用同一个助手绑定和触发设置，保存后可单独调整。</small>
         </div>}
         <label>条目名称<input value={title} onChange={event=>setTitle(event.target.value)} placeholder="条目名称"/></label>
         <div className="world-trigger-choices" role="group" aria-label="触发方式（必填）">
           <label>常驻<input type="checkbox" checked={triggerMode==='always'} onChange={event=>setTriggerMode(event.target.checked?'always':null)}/></label>
           <label>关键词<input type="checkbox" checked={triggerMode==='keywords'} onChange={event=>setTriggerMode(event.target.checked?'keywords':null)}/></label>
         </div>
         {!triggerMode&&<small className="world-trigger-hint">常驻：每轮都用。关键词：聊到对应词才用。</small>}
         {triggerMode==='keywords'&&<>
           <label>关键词<div className="world-keyword-row">
             <input value={keywords} onChange={event=>setKeywords(event.target.value)} placeholder="例如：雾潮、灯塔"/>
             <button data-icon-action="" type="button" aria-label="追加关键词分隔符" onClick={()=>setKeywords(v=>v.trim()?(v.trim().endsWith(',')?v:v+', '):'')}><IconPlus size={14}/></button>
           </div><small>至少填写一个关键词，多个词用逗号分隔。</small></label>
           <details className="world-match-options"><summary>关键词高级选项</summary>
             <div className="world-inline-toggles">
               <label><input type="checkbox" checked={useRegex} onChange={event=>setUseRegex(event.target.checked)}/>使用正则</label>
               <label><input type="checkbox" checked={caseSensitive} onChange={event=>setCaseSensitive(event.target.checked)}/>区分大小写</label>
             </div>
           </details>
         </>}
         <ExpandableTextarea fieldLabel="内容" fieldClassName="world-content-label" expandLabel="全屏编辑内容"
           value={content} onChange={event=>setContent(event.target.value)} placeholder="写下世界设定……" rows={6}/>
         <div className="world-bound-roles"><b>给谁用</b><small>通用条目对全部助手生效；也可以只给某一位助手用。</small>
           <SoftSelect ariaLabel="绑定角色" value={people.length>0&&boundCharacters.length===people.length&&people.every(p=>boundCharacters.includes(p))?'all':boundCharacters.length===0?currentPerson:boundCharacters.length===1?boundCharacters[0]:'multi'}
             onChange={v=>{if(v==='all')setBoundCharacters([...people]);else if(v!=='multi')setBoundCharacters([v])}}
             options={[{value:'all',label:'通用（全部助手）'},...(boundCharacters.length>1&&!(people.length>0&&boundCharacters.length===people.length&&people.every(p=>boundCharacters.includes(p)))?[{value:'multi',label:'当前：'+boundCharacters.map(label).join('、')}]:[]),...[...new Set([...people,...boundCharacters])].map(p=>({value:p,label:label(p)}))]}/>
         </div>
       </div>
       <div className="world-editor-side">
         <label className="world-switch-row"><b>启用条目</b><input type="checkbox" checked={enabled} onChange={event=>setEnabled(event.target.checked)}/></label>
         <div className="world-injection-fields">
           <InjectionField name="注入目标"><SoftSelect ariaLabel="注入目标" value={target} onChange={v=>setTarget(v as WorldEntry['target'])}
             options={[{value:'system',label:'系统提示词'},{value:'user',label:'用户消息'},{value:'assistant',label:'助手消息'}]}/>
           </InjectionField>
           <InjectionField name="注入位置"><SoftSelect ariaLabel="注入位置" value={position} onChange={v=>setPosition(v as WorldEntry['position'])}
             options={[{value:'top',label:'顶部'},{value:'tail',label:'尾部'},{value:'depth',label:'按深度插入'}]}/>
             {target==='assistant'&&<small>助手消息固定插在本轮用户消息之前。</small>}
           </InjectionField>
           {position==='depth'&&<label>插入深度<NumberField min={0} max={100} value={depth} onChange={setDepth}/>
             <small>0 最靠近最新消息，数值越大越靠前。</small></label>}
           <label>优先级<NumberField min={-100} max={100} value={priority} onChange={setPriority}/></label>
         </div>
       </div>
     </div>
     <div className="world-actions world-save-actions">
       <button type="button" disabled={!canSave} onClick={save}>{documentSections.length>1?'保存 '+selectedSections.length+' 条':'保存条目'}</button>
       {editing&&<button type="button" onClick={clear}>取消</button>}
     </div>
   </section>
 </div>

 </div>
}
