import {useEffect,useState} from 'react'
import {isLocalMode} from './apiBase.mjs'
import {fetchAutoOrganize,saveAutoOrganize} from './memoryGovernance'
import {DEFAULT_ARCHIVE_DAYS,MAX_ARCHIVE_DAYS,MIN_ARCHIVE_DAYS} from './memoryAutoRules.mjs'
import {LOCAL_MEMORY_RULES_CHANGED,readLocalAuto,writeLocalAuto} from './memoryLocalOrganize.mjs'
import './MemoryAutoRules.css'

type Rules = {autoConfirm:boolean;autoMerge?:boolean;archiveAfterDays?:number}

export function MemoryAutoRules({person}:{person:string}){
  const local=isLocalMode()
  const [open,setOpen]=useState(false)
  const [saved,setSaved]=useState<Rules | null>(null)
  const [confirm,setConfirm]=useState(true)
  const [merge,setMerge]=useState(false)
  const [archive,setArchive]=useState(false)
  const [days,setDays]=useState(String(DEFAULT_ARCHIVE_DAYS))
  const [loading,setLoading]=useState(false)
  const [saving,setSaving]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  useEffect(()=>{
    if(!open)return
    let active=true
    setLoading(true)
    setError('')
    const read=local ? Promise.resolve(readLocalAuto(person)) : fetchAutoOrganize(person)
    void read.then(value=>{
      if(!active)return
      setSaved(value)
      setConfirm(value.autoConfirm)
      setMerge(value.autoMerge===true)
      setArchive(!!value.archiveAfterDays)
      setDays(String(value.archiveAfterDays || DEFAULT_ARCHIVE_DAYS))
    }).catch(error=>{if(active)setError(error instanceof Error ? error.message : '读取整理规则失败')})
      .finally(()=>{if(active)setLoading(false)})
    return ()=>{active=false}
  },[open,local,person])

  const supported=local || typeof saved?.autoMerge==='boolean' && typeof saved?.archiveAfterDays==='number'
  const number=Number(days)
  const valid=!archive || Number.isInteger(number) && number>=MIN_ARCHIVE_DAYS && number<=MAX_ARCHIVE_DAYS
  const archiveAfterDays=archive ? number : 0
  const dirty=Boolean(saved && (confirm!==saved.autoConfirm || supported && (merge!==saved.autoMerge || archiveAfterDays!==saved.archiveAfterDays)))
  async function save(){
    if(!valid || !dirty || saving || loading)return
    const patch={autoConfirm:confirm,...(supported ? {autoMerge:merge,archiveAfterDays} : {})}
    setSaving(true);setError('');setNotice('')
    try{
      const result = local
        ? (writeLocalAuto(patch,person),readLocalAuto(person))
        : await saveAutoOrganize(person,patch)
      if(result.autoConfirm!==confirm || supported && (result.autoMerge!==merge || result.archiveAfterDays!==archiveAfterDays)) throw Error('整理规则没有保存成功，请重试')
      setSaved(result)
      setNotice('整理规则已保存')
      if(local)window.dispatchEvent(new CustomEvent(LOCAL_MEMORY_RULES_CHANGED,{detail:person}))
    }catch(error){setError(error instanceof Error ? error.message : '保存失败')}
    finally{setSaving(false)}
  }
  return <details className="memory-auto-rule-disclosure" onToggle={e=>{const next=e.currentTarget.open;setOpen(next);setLoading(next);setNotice('')}}>
    <summary>AI 自动整理规则</summary>
    <div className="memory-auto-rule-content">
      {loading&&<p role="status">正在读取整理规则…</p>}
      {open&&saved&&!loading&&<>
        <label className="memory-auto-rule-option">
          <span><b>整理出的新记忆直接生效</b><small>不勾选时先进入候选，待你确认。</small></span>
          <input type="checkbox" aria-label="整理出的新记忆直接生效" checked={confirm} disabled={saving} onChange={e=>setConfirm(e.target.checked)}/>
        </label>
        <label className="memory-auto-rule-option">
          <span><b>相似记忆自动合并</b><small>仅合并有把握是同一事实的条目，保留原记录与来源。</small></span>
          <input type="checkbox" checked={merge} disabled={saving||!supported} onChange={e=>setMerge(e.target.checked)}/>
        </label>
        <label className="memory-auto-rule-option">
          <span><b>长期未唤醒自动归档</b><small>只归档超过设定天数、未更新也未被召回的生效记忆。</small></span>
          <input type="checkbox" checked={archive} disabled={saving||!supported} onChange={e=>setArchive(e.target.checked)}/>
        </label>
        {archive&&<label className="memory-auto-rule-days">未唤醒天数
          <input type="number" min={MIN_ARCHIVE_DAYS} max={MAX_ARCHIVE_DAYS} step={1} value={days} onChange={e=>setDays(e.target.value)} disabled={saving||!supported} aria-invalid={!valid}/>
        </label>}
        {!supported&&<p>当前服务器版本不支持合并与归档规则，需要更新栖间服务器。</p>}
        <div className="memory-auto-rule-footer"><button type="button" disabled={!dirty||!valid||saving} onClick={()=>void save()}>{saving?'保存中…':'保存规则'}</button>
          {notice&&<small role="status">{notice}</small>}
        </div>
      </>}
      {error&&<p role="alert">{error}</p>}
    </div>
  </details>
}
