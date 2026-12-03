import { useEffect, useId, useLayoutEffect, useRef, useState, type ChangeEvent } from 'react'
import './WorldbookEditor.css'
import { pushBackHandler } from './backStack.mjs'
import { ASSISTANT_IDS, toAssistantId } from './assistantIdentity'
import { SoftSelect } from './SoftSelect'
import { confirmDialog, alertDialog } from './uiDialog'
import { IconArrowDown, IconArrowUp, IconChevronDown, IconChevronRight, IconClose, IconPlus, IconSearch } from './icons'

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
 const clear=()=>{setShowForm(false);setEditing(null);setTitle('');setKeywords('');setContent('');setAlways(false);setEnabled(true);setBoundCharacters([fallbackPerson]);setUseRegex(false);setCaseSensitive(false);setTarget('system');setPosition('tail');setDepth(4);setPriority(0)}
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
   <section className="worldbook-list">
     <h4>已添加的条目<small>{searchText?`${visible.length} / ${entries.length}`:entries.length}</small></h4>
     {!visible.length&&<p className="worldbook-empty" role="status">{searchText?'没有匹配的条目。':'还没有条目。'}</p>}
     {visible.map(e=>{
       const bound=e.boundCharacters.includes(currentPerson)
       const currentBinding=bound?'已关联':'未关联'
       return <article className={'world-entry'+(openId===e.id?' open':'')} key={e.id}>
         <div className="world-entry-heading">
           <button type="button" className="world-entry-toggle" aria-expanded={openId===e.id} title={e.title} onClick={()=>setOpenId(openId===e.id?null:e.id)}>
             <b>{e.title}</b>
             {viewedPerson&&<small className="world-entry-current-binding" data-bound={bound} title={label(currentPerson)+' · '+currentBinding}>{currentBinding}</small>}
             <span className="world-entry-caret" aria-hidden="true">{openId===e.id?<IconChevronDown size={13}/>:<IconChevronRight size={13}/>}</span>
           </button>
           <input type="checkbox" className="tray-switch world-entry-switch" checked={e.enabled} aria-label={e.enabled?'停用这条世界书':'启用这条世界书'}
             onChange={v=>onChange(entriesRef.current.map(x=>x.id===e.id?{...x,enabled:v.target.checked}:x))}/>
         </div>
         {openId===e.id&&<>
           <small>{e.always?'常驻激活':'关键词：'+(e.keywords||'未设置')}</small>
           <p>{e.content}</p>
           <div className="world-entry-meta"><span>{({system:'系统提示词',user:'用户消息',assistant:'助手消息'})[e.target]}</span><span>{({top:'顶部',tail:'尾部',depth:'按深度插入'})[e.position]}{e.position==='depth'?' · '+e.depth:''}</span><span>优先级 {e.priority}</span></div>
           <div className="world-entry-bindings"><small>绑定角色</small><span>{e.boundCharacters.map(label).join('、')||'未绑定（到聊天里再选）'}</span></div>
           <div className="world-actions"><button type="button" onClick={()=>edit(e)}>编辑</button><button type="button" onClick={()=>void remove(e.id)}>删除</button></div>
         </>}
       </article>
     })}
   </section>
 </div><div className="worldbook-form-page" hidden={!showForm}><div className="worldbook-form-head"><button type="button" className="worldbook-back" aria-label="关闭表单" onClick={closeForm}>×</button><b>{editing?'编辑条目':'新增世界书'}</b></div><section className="world-editor"><div className="world-editor-grid"><div className="world-editor-main"><label>条目名称<input value={title} onChange={e=>setTitle(e.target.value)} placeholder="条目名称"/></label><div className="world-trigger-setting"><b>什么时候使用</b><SoftSelect ariaLabel="触发方式" value={always?'always':'keyword'} onChange={v=>setAlways(v==='always')} options={[{value:'always',label:'常驻'},{value:'keyword',label:'关键词'}]}/><small>{always?'每次聊天都会带上这条设定。':'聊天提到关键词时，才带上这条设定。'}</small></div>{!always&&<><label>关键词<div className="world-keyword-row"><input value={keywords} onChange={e=>setKeywords(e.target.value)} placeholder="例如：雾潮、灯塔"/><button type="button" onClick={()=>setKeywords(v=>v.trim()?(v.trim().endsWith(',')?v:v+', '):'')}><IconPlus size={14}/></button></div><small>逗号分隔；留空不会触发。</small></label><details className="world-match-options"><summary>关键词高级选项</summary><div className="world-inline-toggles"><label><input type="checkbox" checked={useRegex} onChange={e=>setUseRegex(e.target.checked)}/>使用正则</label><label><input type="checkbox" checked={caseSensitive} onChange={e=>setCaseSensitive(e.target.checked)}/>区分大小写</label></div></details></>}<label className="world-content-label">内容<textarea value={content} onChange={e=>setContent(e.target.value)} placeholder="写下世界设定……" rows={6}/></label></div><div className="world-editor-side"><label className="world-switch-row"><span><b>启用条目</b><small>关闭后不会注入</small></span><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/></label><details className="settings-form-details"><summary>高级注入设置</summary><label>注入目标<SoftSelect ariaLabel="注入目标" value={target} onChange={v=>setTarget(v as WorldEntry['target'])} options={[{value:'system',label:'系统提示词'},{value:'user',label:'用户消息'},{value:'assistant',label:'助手消息'}]}/><small>{target==='system'?'作为给模型的背景说明，通常选这个。':target==='user'?'以用户消息的形式发给模型，不会显示为你的聊天气泡。':'以助手消息的形式发给模型，不会显示为真实回复。'}</small></label><label>注入位置<SoftSelect ariaLabel="注入位置" value={position} onChange={v=>setPosition(v as WorldEntry['position'])} options={[{value:'top',label:'顶部'},{value:'tail',label:'尾部'},{value:'depth',label:'按深度插入'}]}/><small>{target==='assistant'?'助手消息会插在当前用户消息之前，位置选项对它不生效。':position==='depth'?'按最近消息往前数，放入对应位置。':target==='system'?'控制世界书内容在系统说明中的先后。':position==='top'?'放在本次用户消息内容之前。':'放在本次用户消息内容之后。'}</small></label>{position==='depth'&&<label>插入深度<NumberField min={0} max={100} value={depth} onChange={setDepth}/><small>0 表示靠近最新消息，数值越大越靠前。</small></label>}<label>优先级<NumberField min={-100} max={100} value={priority} onChange={setPriority}/><small>数字越大越靠前，默认为 0。</small></label></details></div></div><div className="world-bound-roles"><b>绑定角色</b><small>通用条目对全部助手生效；不绑定时在聊天中选择。</small><SoftSelect ariaLabel="绑定角色" value={people.length>0&&boundCharacters.length===people.length&&people.every(p=>boundCharacters.includes(p))?'all':boundCharacters.length===0?'none':boundCharacters.length===1?boundCharacters[0]:'multi'} onChange={v=>{if(v==='all')setBoundCharacters([...people]);else if(v==='none')setBoundCharacters([]);else if(v!=='multi')setBoundCharacters([v])}} options={[{value:'all',label:'通用（全部助手）'},{value:'none',label:'不绑定（到聊天里再选）'},...(boundCharacters.length>1&&!(people.length>0&&boundCharacters.length===people.length&&people.every(p=>boundCharacters.includes(p)))?[{value:'multi',label:'当前：'+boundCharacters.map(label).join('、')}]:[]),...[...new Set([...people,...boundCharacters])].map(p=>({value:p,label:label(p)}))]}/></div><div className="world-actions world-save-actions"><button type="button" disabled={!title.trim()||!content.trim()} onClick={save}>保存条目</button>{editing&&<button type="button" onClick={clear}>取消</button>}</div></section></div></div>
}
