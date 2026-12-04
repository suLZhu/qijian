import {useState} from 'react'
import {ExpandableTextarea} from './ExpandableTextarea'
import {IconGamepad,IconLock,IconPlus} from './icons'
import {PaperPanel} from './WindowHome'
import {confirmDialog} from './uiDialog'

const STORAGE='ai-home.companionCircle.v1'
type Post={id:string;at:string;text:string;audience:string|null}
const read=():Post[]=>{
  try{
    const entries:unknown=JSON.parse(localStorage.getItem(STORAGE)||'[]')
    return Array.isArray(entries)?entries.filter((item):item is Post=>item&&typeof item.id==='string'&&typeof item.at==='string'&&typeof item.text==='string'&&(item.audience===null||typeof item.audience==='string')):[]
  }catch{return []}
}

export function CompanionCircle({assistants}:{assistants:{id:string;name:string}[]}){
  const [posts,setPosts]=useState(read)
  const [panel,setPanel]=useState<'post'|'games'|null>(null)
  const [text,setText]=useState('')
  const [audience,setAudience]=useState('')
  const [error,setError]=useState('')
  const hide=()=>{setPanel(null);setError('')}
  const save=(next:Post[])=>{
    try{localStorage.setItem(STORAGE,JSON.stringify(next));setPosts(next);return true}
    catch{setError('这台设备未能保存动态，原有内容没有更改。');return false}
  }
  function publish(){
    const value=text.trim()
    if(!value||(audience&&!assistants.some(assistant=>assistant.id===audience)))return
    const post={id:globalThis.crypto?.randomUUID?.()||Date.now().toString(36)+'-'+Math.random().toString(36).slice(2),at:new Date().toISOString(),text:value,audience:audience||null}
    if(!save([post,...read()]))return
    setText('');setAudience('');hide()
  }
  return <section className="qj-page qj-circle">
    <div className="qj-circle-head">
      <div><h2>负一屏 · 三人圈子</h2><small><IconLock size={12}/>仅保存在这台设备，不会发送给助手</small></div>
      <button type="button" className="qj-action" onClick={()=>{setError('');setPanel('post')}}><IconPlus size={15}/>发动态</button>
    </div>
    {!posts.length&&<p className="qj-circle-empty">圈子还很安静，写一条动态吧。</p>}
    {posts.map(post=><article className="qj-circle-post" key={post.id}>
      <header><strong>我</strong><small>{post.audience?'指定：'+(assistants.find(assistant=>assistant.id===post.audience)?.name||'已移除的助手'):'圈内可见（未发送）'}</small></header>
      <p>{post.text}</p>
      <footer>
        <time dateTime={post.at}>{new Date(post.at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time>
        <button type="button" className="qj-action" onClick={async()=>{
          if(await confirmDialog({title:'删除动态',message:'删除这条本机动态？',confirmLabel:'删除',danger:true}))save(read().filter(row=>row.id!==post.id))
        }}>删除</button>
      </footer>
    </article>)}
    {error&&panel!=='post'&&<p role="alert">{error}</p>}
    <button type="button" className="qj-action qj-circle-game" onClick={()=>setPanel('games')}><IconGamepad size={17}/>小游戏与自主足迹</button>
    {panel==='post'&&<PaperPanel title="发动态" onClose={hide}>
      <form className="qj-circle-form" onSubmit={event=>{event.preventDefault();publish()}}>
        <ExpandableTextarea fieldLabel="动态内容" rows={4} maxLength={1000} value={text} onChange={event=>setText(event.target.value)} placeholder="写下这一刻…" />
        <label>范围标记<select value={audience} onChange={event=>setAudience(event.target.value)}>
          <option value="">圈内可见</option>
          {assistants.map(assistant=><option key={assistant.id} value={assistant.id}>指定：{assistant.name}</option>)}
        </select></label>
        <small>范围只作本机标记，不会共享聊天或记忆。</small>
        {error&&<p role="alert">{error}</p>}
        <button type="submit" className="qj-action" disabled={!text.trim()||!!audience&&!assistants.some(assistant=>assistant.id===audience)}>发布到本机圈子</button>
      </form>
    </PaperPanel>}
    {panel==='games'&&<PaperPanel title="小游戏与自主足迹" onClose={hide}>
      <p>这里先留一个位置。已有小游戏仍可在小手机打开。</p>
    </PaperPanel>}
  </section>
}
