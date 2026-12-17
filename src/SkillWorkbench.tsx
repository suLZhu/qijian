import {ExpandableTextarea} from './ExpandableTextarea'
import {useRef,useState,type ChangeEvent,type FormEvent} from 'react'
import {IconChevronDown,IconChevronUp,IconFile,IconPlus,IconSearch} from './icons'
import {parseSkillMarkdown,SKILLS_KEY_PREFIX,type SkillRecord} from './skills.mjs'
import {confirmDialog} from './uiDialog'
import './SkillWorkbench.css'

type Draft=Pick<SkillRecord,'name'|'description'|'instructions'>
const blank:Draft={name:'',description:'',instructions:''}

export function SkillWorkbench({person}:{person:string}){
  const storageKey=SKILLS_KEY_PREFIX+person
  const [skills,setSkills]=useState<SkillRecord[]>(()=>{
    try{const value=JSON.parse(localStorage.getItem(storageKey)||'[]');return Array.isArray(value)?value:[]}catch{return []}
  })
  const [draft,setDraft]=useState<Draft|null>(null)
  const [editing,setEditing]=useState<string|null>(null)
  const [expanded,setExpanded]=useState<string|null>(null)
  const [notice,setNotice]=useState('')
  const [query,setQuery]=useState('')
  const fileRef=useRef<HTMLInputElement>(null)
  // Use a ref for asynchronous file/confirmation callbacks without sharing lists across assistants.
  const current=useRef(skills)
  const needle=query.trim().toLowerCase()
  const visible=skills.filter(s=>[s.name,s.description,s.instructions].join(' ').toLowerCase().includes(needle))

  function update(apply:(old:SkillRecord[])=>SkillRecord[]){
    const updated=apply(current.current)
    try{localStorage.setItem(storageKey,JSON.stringify(updated))}catch{setNotice('无法保存技能，请检查本地存储');return false}
    current.current=updated
    setSkills(updated)
    return true
  }
  function closeEditor(){setDraft(null);setEditing(null)}
  function save(event:FormEvent){
    event.preventDefault()
    if(!draft?.name.trim()||!draft.instructions.trim())return
    const item={
      id:editing||crypto.randomUUID(),
      name:draft.name.trim(),description:draft.description.trim(),instructions:draft.instructions.trim(),
      enabled:!editing||current.current.find(s=>s.id===editing)?.enabled!==false,updatedAt:new Date().toISOString(),
    }
    if(update(old=>editing?old.map(s=>s.id===editing?item:s):[item,...old])){setNotice('已保存 '+item.name);closeEditor()}
  }
  async function importFile(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0]
    event.currentTarget.value=''
    if(!file)return
    try{
      const parsed=parseSkillMarkdown(await file.text())
      if(!parsed.instructions){setNotice('文件里没有可用内容');return}
      const name=(parsed.name||file.name.replace(/\.md$/i,'')).slice(0,100)
      if(!name.trim()){setNotice('文件里没有技能名称');return}
      const item={...parsed,id:crypto.randomUUID(),name,description:parsed.description.slice(0,300),enabled:true,updatedAt:new Date().toISOString()}
      if(update(old=>[item,...old]))setNotice('已导入 '+name)
    }catch(error){setNotice('导入失败：'+(error instanceof Error?error.message:String(error)))}
  }
  async function remove(skill:SkillRecord){
    if(await confirmDialog({title:'删除技能',message:'删除「'+skill.name+'」？',confirmLabel:'删除',danger:true})){
      if(update(old=>old.filter(s=>s.id!==skill.id))){if(editing===skill.id)closeEditor();setNotice('已删除 '+skill.name)}
    }
  }
  return <section className="skill-workbench" aria-label="SKILL 技能库">
    <div className="skill-toolbar">
      <label className="skill-search"><IconSearch size={15}/><input type="search" aria-label="搜索技能" placeholder="搜索技能" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <button data-icon-action="" type="button" aria-label="导入 SKILL.md" title="导入 SKILL.md" onClick={()=>fileRef.current?.click()}><IconFile size={16}/></button>
      <button data-icon-action="" type="button" aria-label="新增技能" title="新增技能" aria-expanded={!!draft&&!editing} onClick={()=>{setEditing(null);setDraft(draft&&!editing?null:blank)}}><IconPlus size={16}/></button>
      <input ref={fileRef} hidden type="file" accept=".md,text/markdown,text/plain" aria-label="选择 SKILL.md 文件" onChange={e=>void importFile(e)}/>
    </div>
    {notice&&<p className="skill-note" role="status">{notice}</p>}
    {draft&&<form className="settings-form skill-editor" onSubmit={save}>
      <h3>{editing?'编辑技能':'新增技能'}</h3>
      <label>技能名称<input required maxLength={100} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      <ExpandableTextarea fieldLabel="简介" fieldClassName="settings-form-row settings-form-stacked" rows={2} maxLength={300} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/>
      <ExpandableTextarea fieldLabel="工作流程与规则" fieldClassName="settings-form-row settings-form-stacked" required rows={5} value={draft.instructions} onChange={e=>setDraft({...draft,instructions:e.target.value})} placeholder="触发条件、步骤、限制与输出格式"/>
      <div className="skill-actions"><button type="submit" className="ui-btn-primary" disabled={!draft.name.trim()||!draft.instructions.trim()}>{editing?'保存修改':'保存技能'}</button><button type="button" className="ui-btn" onClick={closeEditor}>取消</button></div>
    </form>}
    <div className="skill-list">{visible.map(skill=><details key={skill.id} open={expanded===skill.id} className="skill-record">
      <summary onClick={e=>{e.preventDefault();setExpanded(value=>value===skill.id?null:skill.id)}}><b>{skill.name}</b><small>{skill.enabled?'已启用':'已停用'}</small><span className="skill-expand-icon" aria-hidden="true">{expanded===skill.id?<IconChevronUp size={16}/>:<IconChevronDown size={16}/>}</span></summary>
      <div className="skill-record-detail">
        {skill.description&&<p>{skill.description}</p>}
        <pre>{skill.instructions}</pre>
        {Number.isFinite(Date.parse(skill.updatedAt))&&<small>更新于 {new Date(skill.updatedAt).toLocaleString('zh-CN')}</small>}
        <div className="skill-actions">
          <button type="button" className="ui-btn" onClick={()=>{setEditing(skill.id);setDraft({name:skill.name,description:skill.description,instructions:skill.instructions})}}>编辑</button>
          <button type="button" className="ui-btn" onClick={()=>update(old=>old.map(row=>row.id===skill.id?{...row,enabled:!row.enabled,updatedAt:new Date().toISOString()}:row))}>{skill.enabled?'停用':'启用'}</button>
          <button type="button" className="ui-btn-danger" onClick={()=>void remove(skill)}>删除</button>
        </div>
      </div>
    </details>)}
    {visible.length===0&&<p className="skill-note">{needle?'没有匹配的技能':'暂无技能'}</p>}</div>
  </section>
}
