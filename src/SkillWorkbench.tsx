import {ExpandableTextarea} from './ExpandableTextarea'
import {recordFailure} from './useFailureNotice'
import {useRef,useState,type ChangeEvent,type FormEvent} from 'react'
import {IconSearch,QjChevron} from './icons'
import {loadSkills,parseSkillMarkdown,saveSkills,type SkillRecord} from './skills.mjs'
import {confirmDialog} from './uiDialog'
import './SkillWorkbench.css'

type Draft=Pick<SkillRecord,'name'|'description'|'instructions'>&{triggers:string}
const blank:Draft={name:'',description:'',instructions:'',triggers:''}

export function SkillWorkbench({person}:{person:string}){
  // 读写一律走 skills.mjs 收口（rescan 82c0 P1-2）：直写曾绕过
  // journal 禁写与损坏守卫，读坏回退 [] 后保存即覆盖唯一原文。
  const [skills,setSkills]=useState<SkillRecord[]>(()=>loadSkills(person))
  const [draft,setDraft]=useState<Draft|null>(null)
  const [editing,setEditing]=useState<string|null>(null)
  const [expanded,setExpanded]=useState<string|null>(null)
  const [notice,setNotice]=useState('')
  const [query,setQuery]=useState('')
  const fileRef=useRef<HTMLInputElement>(null)
  const needle=query.trim().toLowerCase()
  const visible=skills.filter(s=>[s.name,s.description,s.instructions].join(' ').toLowerCase().includes(needle))

  function update(apply:(old:SkillRecord[])=>SkillRecord[]){
    let updated:SkillRecord[]
    try{updated=saveSkills(person,apply(loadSkills(person)))}
    catch(error){setNotice(recordFailure(error instanceof Error?error.message:'无法保存技能，请检查本地存储','SKILL'));return false}
    setSkills(updated)
    return true
  }
  function closeEditor(){setDraft(null);setEditing(null)}
  function save(event:FormEvent){
    event.preventDefault()
    if(!draft?.name.trim()||!draft.instructions.trim())return
    const item={
      id:editing||crypto.randomUUID(),
      name:draft.name.trim(),description:draft.description.trim(),instructions:draft.instructions.trim(),triggers:draft.triggers.split(/[,，、\n]/).map(w=>w.trim()).filter(Boolean),
      enabled:true,updatedAt:new Date().toISOString(),
    }
    if(update(old=>{
      if(!editing)return [item,...old]
      const latest=old.find(s=>s.id===editing)
      if(!latest)throw Error('这项技能已被删除，不能覆盖已删除的数据')
      return old.map(s=>s.id===editing?{...item,enabled:latest.enabled}:s)
    })){setNotice('已保存 '+item.name);closeEditor()}
  }
  async function importFile(event:ChangeEvent<HTMLInputElement>){
    const file=event.currentTarget.files?.[0]
    event.currentTarget.value=''
    if(!file)return
    try{
      const parsed=parseSkillMarkdown(await file.text())
      if(!parsed.instructions){setNotice(recordFailure('文件里没有可用内容','SKILL'));return}
      const name=(parsed.name||file.name.replace(/\.md$/i,'')).slice(0,100)
      if(!name.trim()){setNotice(recordFailure('文件里没有技能名称','SKILL'));return}
      const item={...parsed,id:crypto.randomUUID(),name,description:parsed.description.slice(0,300),enabled:true,updatedAt:new Date().toISOString()}
      if(update(old=>[item,...old]))setNotice('已导入 '+name)
    }catch(error){setNotice(recordFailure('导入失败：'+(error instanceof Error?error.message:String(error)),'SKILL'))}
  }
  async function remove(skill:SkillRecord){
    if(await confirmDialog({title:'删除技能',message:'删除「'+skill.name+'」？',confirmLabel:'删除',danger:true})){
      if(update(old=>old.filter(s=>s.id!==skill.id))){if(editing===skill.id)closeEditor();setNotice('已删除 '+skill.name)}
    }
  }
  return <section className="skill-workbench" aria-label="SKILL 技能库">
    <div className="skill-toolbar">
      <label className="skill-search"><IconSearch size={15}/><input type="search" aria-label="搜索技能" placeholder="搜索技能" value={query} onChange={e=>setQuery(e.target.value)}/></label>
      <button type="button" className="qj-two-char-btn" aria-label="导入 SKILL.md" title="导入 SKILL.md" onClick={()=>fileRef.current?.click()}>导入</button>
      <button type="button" className="qj-two-char-btn" aria-label="新增技能" title="新增技能" aria-expanded={!!draft&&!editing} onClick={()=>{setEditing(null);setDraft(draft&&!editing?null:blank)}}>新建</button>
      <input ref={fileRef} hidden type="file" accept=".md,text/markdown,text/plain" aria-label="选择 SKILL.md 文件" onChange={e=>void importFile(e)}/>
    </div>
    {notice&&<p className="skill-note" role="status">{notice}</p>}
    {draft&&<form className="settings-form skill-editor" onSubmit={save}>
      <h3>{editing?'编辑技能':'新增技能'}</h3>
      <label>技能名称<input required maxLength={100} value={draft.name} onChange={e=>setDraft({...draft,name:e.target.value})}/></label>
      <ExpandableTextarea fieldLabel="简介" fieldClassName="settings-form-row settings-form-stacked" rows={2} maxLength={300} value={draft.description} onChange={e=>setDraft({...draft,description:e.target.value})}/>
      <label>触发词（逗号分隔，聊到就自动加载全文）<input maxLength={500} value={draft.triggers} onChange={e=>setDraft({...draft,triggers:e.target.value})} placeholder="例如：旅行、行程、订票"/></label>
      <ExpandableTextarea fieldLabel="工作流程与规则" fieldClassName="settings-form-row settings-form-stacked" required rows={5} value={draft.instructions} onChange={e=>setDraft({...draft,instructions:e.target.value})} placeholder="触发条件、步骤、限制与输出格式"/>
      <div className="skill-actions"><button type="submit" className="ui-btn-primary" disabled={!draft.name.trim()||!draft.instructions.trim()}>{editing?'保存修改':'保存技能'}</button><button type="button" className="ui-btn" onClick={closeEditor}>取消</button></div>
    </form>}
    <div className="skill-list">{visible.map(skill=><details key={skill.id} open={expanded===skill.id} className="skill-record">
      <summary onClick={e=>{e.preventDefault();setExpanded(value=>value===skill.id?null:skill.id)}}><b className="qj-disclosure-label">{skill.name}</b><small>{skill.enabled?'已启用':'已停用'}</small><QjChevron open={expanded===skill.id}/></summary>
      <div className="skill-record-detail">
        {skill.description&&<p>{skill.description}</p>}
        <p><small>触发词：{skill.triggers.length?skill.triggers.join('、'):'未设（说到技能名才自动加载，助手也可主动取全文）'}</small></p>
        <pre>{skill.instructions}</pre>
        {Number.isFinite(Date.parse(skill.updatedAt))&&<small>更新于 {new Date(skill.updatedAt).toLocaleString('zh-CN')}</small>}
        <div className="skill-actions">
          <button type="button" className="ui-btn" onClick={()=>{setEditing(skill.id);setDraft({name:skill.name,description:skill.description,instructions:skill.instructions,triggers:skill.triggers.join('、')})}}>编辑</button>
          <button type="button" className="ui-btn" onClick={()=>update(old=>old.map(row=>row.id===skill.id?{...row,enabled:!row.enabled,updatedAt:new Date().toISOString()}:row))}>{skill.enabled?'停用':'启用'}</button>
          <button type="button" className="ui-btn-danger" onClick={()=>void remove(skill)}>删除</button>
        </div>
      </div>
    </details>)}
    {visible.length===0&&<p className="skill-note">{needle?'没有匹配的技能':'暂无技能'}</p>}</div>
  </section>
}
