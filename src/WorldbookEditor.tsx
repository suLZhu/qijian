import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import { createPortal } from 'react-dom'
import { useDialogLayer } from './useDialogLayer'
import './WorldbookEditor.css'
import { pushBackHandler } from './backStack.mjs'
import { ASSISTANT_IDS, toAssistantId } from './assistantIdentity'
import { SoftSelect } from './SoftSelect'
import { confirmDialog, alertDialog } from './uiDialog'
import { IconArrowDown, IconArrowUp, IconBook, IconChevronDown, IconChevronRight, IconClose, IconExpand, IconPlus, IconSearch } from './icons'

// 数字输入：允许先把内容删空再输入新数字（输入框里保留空字符串，失焦才落回 0）。
function NumberField({value,onChange,min,max}:{value:number;onChange:(n:number)=>void;min?:number;max?:number}){
 const [text,setText]=useState(String(value))
 const clamp=(n:number)=>Math.min(max??9999,Math.max(min??0,n))
 return <input type="number" min={min} max={max} value={text}
  onChange={e=>{const t=e.target.value;setText(t);if(t.trim()===''||t==='-')return;const n=Number(t);if(Number.isFinite(n))onChange(clamp(n))}}
  onBlur={()=>{if(text.trim()===''||text==='-'){const n=min??0;onChange(n);setText(String(n))}}}/>
}
export type Person = string
export type WorldEntry = {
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
 const [editing,setEditing]=useState<string|null>(null), [openId,setOpenId]=useState<string|null>(null), [showForm,setShowForm]=useState(false), [title,setTitle]=useState(''), [keywords,setKeywords]=useState(''), [content,setContent]=useState(''), [always,setAlways]=useState(false), [enabled,setEnabled]=useState(true), [query,setQuery]=useState('')
 const [boundCharacters,setBoundCharacters]=useState<Person[]>([fallbackPerson]),[useRegex,setUseRegex]=useState(false),[caseSensitive,setCaseSensitive]=useState(false),[target,setTarget]=useState<WorldEntry['target']>('system'),[position,setPosition]=useState<WorldEntry['position']>('tail'),[depth,setDepth]=useState(4),[priority,setPriority]=useState(0)
 const [fullContent,setFullContent]=useState(false)
 const fullEditor=useRef<HTMLElement>(null)
 useDialogLayer(fullEditor,()=>setFullContent(false),{
   active:showForm&&fullContent,initialFocus:'.world-content-done',overlaySelector:'.world-content-viewport',
 })
 const fileRef=useRef<HTMLInputElement>(null)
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
 const clear=()=>{setFullContent(false);setShowForm(false);setEditing(null);setTitle('');setKeywords('');setContent('');setAlways(false);setEnabled(true);setBoundCharacters([fallbackPerson]);setUseRegex(false);setCaseSensitive(false);setTarget('system');setPosition('tail');setDepth(4);setPriority(0)}
 useEffect(()=>showForm?pushBackHandler(()=>{clear();return true}):undefined,[showForm])
 const save=()=>{if(!title.trim()||!content.trim())return;const entryId=editing||crypto.randomUUID();const previous=editing?entries.find(e=>e.id===editing):undefined;const entry:WorldEntry={...(previous?normalize(previous,fallbackPerson,people):defaults(entryId)),id:entryId,title:title.trim(),keywords:keywords.trim(),content:content.trim(),always,enabled,boundCharacters,useRegex,caseSensitive,target,position,depth,priority};onChange(editing?entries.map(e=>e.id===editing?entry:e):[entry,...entries]);clear()}
 const edit=(e:WorldEntry)=>{setShowForm(true);const x=normalize(e,fallbackPerson,people);setEditing(e.id);setTitle(x.title);setKeywords(x.keywords);setContent(x.content);setAlways(x.always);setEnabled(x.enabled);setBoundCharacters(x.boundCharacters);setUseRegex(x.useRegex);setCaseSensitive(x.caseSensitive);setTarget(x.target);setPosition(x.position);setDepth(x.depth);setPriority(x.priority)}
 const importFile=async(event:ChangeEvent<HTMLInputElement>)=>{const file=event.target.files?.[0];if(!file)return;try{const parsed=JSON.parse(await file.text());const list=Array.isArray(parsed)?parsed:Array.isArray(parsed.entries)?parsed.entries:Array.isArray(parsed.data)?parsed.data:parsed?.entries&&typeof parsed.entries==='object'?Object.values(parsed.entries):null;if(!list)throw new Error('找不到条目数组。请使用本应用导出的 JSON 或包含 entries 数组的世界书 JSON。');const imported=list.map((x:any)=>normalize(x,boundCharacters[0]||fallbackPerson,people)).filter((x:WorldEntry)=>x.title&&x.content).map((x:WorldEntry)=>({...x,id:crypto.randomUUID()}));if(!imported.length)throw new Error('文件里没有可导入的有效条目。');onChange([...imported,...entries]);void alertDialog('已导入 '+imported.length+' 条世界书条目。', '导入完成')}catch(e){void alertDialog('导入失败：'+(e instanceof Error?e.message:'文件格式错误'), '导入失败')}finally{event.target.value=''}}
 const exportFile=()=>{const blob=new Blob([JSON.stringify({format:'ai-home-worldbook',version:1,entries},null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='worldbook.json';a.click();URL.revokeObjectURL(url)}
 const searchText=query.trim().toLocaleLowerCase()
 const visible=entries.map(raw=>normalize(raw,fallbackPerson,people)).filter(e=>!searchText||
   (e.title+' '+e.keywords+' '+e.content).toLocaleLowerCase().includes(searchText))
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

 return <div className="tool-panel worldbook-panel">
 <div className="worldbook-list-page" hidden={showForm}>
   <div className="worldbook-title-row">
     <div><h3>世界书</h3><p className="muted">共 {entries.length} 条</p></div>
     <div className="worldbook-toolbar">
       <button ref={searchToggle} type="button" title={searchOpen?'收起搜索':'搜索世界书'} aria-label={searchOpen?'收起世界书搜索':'搜索世界书'}
         aria-expanded={searchOpen} aria-controls={searchOpen?searchId:undefined}
         onClick={()=>searchOpen?closeSearch():setSearchOpen(true)}><IconSearch size={15}/></button>
       <button type="button" className="worldbook-add-btn" title="添加世界书" aria-label="添加世界书" onClick={openNew}><IconPlus size={15}/></button>
       <button type="button" title="导入 JSON" aria-label="导入 JSON" onClick={()=>fileRef.current?.click()}><IconArrowDown size={15}/></button>
       <button type="button" title="导出世界书" aria-label="导出世界书" onClick={exportFile}><IconArrowUp size={15}/></button>
       <input ref={fileRef} type="file" accept=".json,application/json" hidden onChange={importFile}/>
     </div>
   </div>
   {searchOpen&&<div className="worldbook-search-row" id={searchId}>
     <input ref={searchInput} type="search" className="worldbook-search-input" aria-label="搜索世界书条目"
       placeholder="搜索名称 / 关键词 / 正文…" value={query} onChange={e=>{
         if(!e.target.value){closeSearch();return}
         setQuery(e.target.value)
       }}
       onKeyDown={e=>{if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closeSearch()}}}/>
     <button type="button" className="worldbook-search-dismiss" aria-label="清空并收起世界书搜索" title="清空并收起" onClick={closeSearch}><IconClose size={15}/></button>
   </div>}
   <section className="worldbook-list worldbook-catalog">
     <h4>已添加的条目<small>{searchText?`${visible.length} / ${entries.length}`:entries.length}</small></h4>
     {!visible.length&&<p className="worldbook-empty" role="status">{searchText?'没有匹配的条目。':'还没有条目。'}</p>}
     {visible.map(e=>{
       const expanded=openId===e.id
       const targetLabel=({system:'系统提示词',user:'用户消息',assistant:'助手消息'})[e.target]
       const positionLabel=({top:'顶部',tail:'尾部',depth:'深度 '+e.depth})[e.position]
       const keywordLabel=e.keywords||'未设置关键词'
       return <article className="worldbook-entry-card" key={e.id}>
         <div className="worldbook-card-head">
           <button type="button" className="worldbook-card-title" aria-expanded={expanded} title={e.title}
             onClick={()=>setOpenId(expanded?null:e.id)}>
             <IconBook size={16}/><b>{e.title}</b>{e.always&&<small>常驻</small>}
           </button>
           <input type="checkbox" checked={e.enabled} aria-label={e.enabled?'停用「'+e.title+'」':'启用「'+e.title+'」'}
             onChange={event=>onChange(entriesRef.current.map(x=>x.id===e.id?{...x,enabled:event.target.checked}:x))}/>
         </div>
         <button type="button" className="worldbook-card-preview" aria-expanded={expanded}
           aria-label={(expanded?'收起详情：':'展开详情：')+e.title} onClick={()=>setOpenId(expanded?null:e.id)}>
           <span className="worldbook-card-meta" title={expanded?undefined:keywordLabel}>
             <span>{keywordLabel}</span><span>优先级 {e.priority}</span><span>扫描 {e.scanDepth}</span>
             <span>{targetLabel} · {positionLabel}</span>
           </span>
           {expanded?<IconChevronDown size={14}/>:<IconChevronRight size={14}/>}
         </button>
         {expanded&&<div className="worldbook-card-detail">
           {e.keywords&&<small>关键词：{e.keywords}</small>}
           <p>{e.content}</p>
           {!!e.boundCharacters.length&&<small>绑定角色：{e.boundCharacters.map(label).join('、')}</small>}
         </div>}
         <div className="world-actions worldbook-card-actions">
           <button type="button" aria-label={'编辑「'+e.title+'」'} onClick={()=>edit(e)}>编辑</button>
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
           <button type="button" aria-label={'删除「'+e.title+'」'} onClick={()=>void remove(e.id)}>删除</button>
         </div>
       </article>
     })}
   </section>
 </div>
 <div className="worldbook-form-page" hidden={!showForm}>
   <div className="worldbook-form-head">
     <button type="button" className="worldbook-back" aria-label="关闭表单" onClick={closeForm}>×</button><b>{editing?'编辑条目':'新增世界书'}</b>
   </div>
   <section className="world-editor">
     <div className="world-editor-grid">
       <div className="world-editor-main">
         <label>条目名称<input value={title} onChange={event=>setTitle(event.target.value)} placeholder="条目名称"/></label>
         <div className="world-trigger-choices" role="group" aria-label="触发方式">
           <label>常驻<input type="checkbox" checked={always} onChange={event=>setAlways(event.target.checked)}/></label>
           <label>关键词<input type="checkbox" checked={!always} onChange={event=>setAlways(!event.target.checked)}/></label>
         </div>
         {!always&&<>
           <label>关键词<div className="world-keyword-row">
             <input value={keywords} onChange={event=>setKeywords(event.target.value)} placeholder="例如：雾潮、灯塔"/>
             <button type="button" aria-label="追加关键词分隔符" onClick={()=>setKeywords(v=>v.trim()?(v.trim().endsWith(',')?v:v+', '):'')}><IconPlus size={14}/></button>
           </div><small>逗号分隔；留空不会触发。</small></label>
           <details className="world-match-options"><summary>关键词高级选项</summary>
             <div className="world-inline-toggles">
               <label><input type="checkbox" checked={useRegex} onChange={event=>setUseRegex(event.target.checked)}/>使用正则</label>
               <label><input type="checkbox" checked={caseSensitive} onChange={event=>setCaseSensitive(event.target.checked)}/>区分大小写</label>
             </div>
           </details>
         </>}
         <div className="world-content-label">
           <div className="world-content-field-head">
             <label htmlFor={searchId+'-content'}>内容</label>
             <button type="button" aria-label="全屏编辑内容" title="全屏编辑内容" onClick={()=>setFullContent(true)}><IconExpand size={15}/></button>
           </div>
           <textarea id={searchId+'-content'} value={content} onChange={event=>setContent(event.target.value)}
             placeholder="写下世界设定……" rows={6}/>
         </div>
       </div>
       <div className="world-editor-side">
         <label className="world-switch-row"><b>启用条目</b><input type="checkbox" checked={enabled} onChange={event=>setEnabled(event.target.checked)}/></label>
         <fieldset className="world-injection-fields">
           <legend>高级注入设置</legend>
           <label>注入目标<SoftSelect ariaLabel="注入目标" value={target} onChange={v=>setTarget(v as WorldEntry['target'])}
             options={[{value:'system',label:'系统提示词'},{value:'user',label:'用户消息'},{value:'assistant',label:'助手消息'}]}/>
           </label>
           <label>注入位置<SoftSelect ariaLabel="注入位置" value={position} onChange={v=>setPosition(v as WorldEntry['position'])}
             options={[{value:'top',label:'顶部'},{value:'tail',label:'尾部'},{value:'depth',label:'按深度插入'}]}/>
             {target==='assistant'&&<small>助手消息固定插在本轮用户消息之前。</small>}
           </label>
           {position==='depth'&&<label>插入深度<NumberField min={0} max={100} value={depth} onChange={setDepth}/>
             <small>0 最靠近最新消息，数值越大越靠前。</small></label>}
           <label>优先级<NumberField min={-100} max={100} value={priority} onChange={setPriority}/></label>
         </fieldset>
       </div>
     </div>
     <div className="world-bound-roles"><b>绑定角色</b><small>通用条目对全部助手生效；不绑定时在聊天中选择。</small>
       <SoftSelect ariaLabel="绑定角色" value={people.length>0&&boundCharacters.length===people.length&&people.every(p=>boundCharacters.includes(p))?'all':boundCharacters.length===0?'none':boundCharacters.length===1?boundCharacters[0]:'multi'}
         onChange={v=>{if(v==='all')setBoundCharacters([...people]);else if(v==='none')setBoundCharacters([]);else if(v!=='multi')setBoundCharacters([v])}}
         options={[{value:'all',label:'通用（全部助手）'},{value:'none',label:'不绑定（到聊天里再选）'},...(boundCharacters.length>1&&!(people.length>0&&boundCharacters.length===people.length&&people.every(p=>boundCharacters.includes(p)))?[{value:'multi',label:'当前：'+boundCharacters.map(label).join('、')}]:[]),...[...new Set([...people,...boundCharacters])].map(p=>({value:p,label:label(p)}))]}/>
     </div>
     <div className="world-actions world-save-actions">
       <button type="button" disabled={!title.trim()||!content.trim()} onClick={save}>保存条目</button>
       {editing&&<button type="button" onClick={clear}>取消</button>}
     </div>
   </section>
 </div>
 {showForm&&fullContent&&createPortal(<div className="world-content-viewport">
   <section className="world-content-screen" ref={fullEditor} role="dialog" aria-label="全屏编辑内容" aria-modal="true" tabIndex={-1}>
     <header><b>编辑内容</b><button className="world-content-done" type="button" onClick={()=>setFullContent(false)}>完成</button></header>
     <textarea aria-label="世界书正文" value={content} onChange={event=>setContent(event.target.value)} placeholder="写下世界设定……"/>
   </section>
 </div>,document.body)}
 </div>
}
