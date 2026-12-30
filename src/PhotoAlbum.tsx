import {localDayKey} from './timeContext.mjs'
import {useFailureNotice} from './useFailureNotice'
import {ExpandableTextarea} from './ExpandableTextarea'
import {useEffect,useRef,useState} from 'react'
import {addAlbumPhoto,albumAsset,ALBUM_UPDATED,editAlbumPhoto,listAlbum,purgeAlbumPhoto,type AlbumPhoto} from './albumStore.mjs'
import {pushBackHandler} from './backStack.mjs'
import {confirmDialog} from './uiDialog'
import {DateField} from './ThemedFields'
import {IconBack,IconChevronRight,IconPhoto,IconPlus} from './icons'
import './PhotoAlbum.css'

export function AlbumImage({row,decorative=false}:{row:AlbumPhoto;decorative?:boolean}){
  const [image,setImage]=useState<{key:string;url:string}|null>(null)
  const key=JSON.stringify([row.workspaceId,row.userId,row.assistantId,row.personaVersion,row.id,row.digest])
  useEffect(()=>{
    let active=true,objectUrl=''
    void albumAsset(row).then(blob=>{
      if(!active)return
      if(blob)objectUrl=URL.createObjectURL(blob)
      setImage({key,url:objectUrl})
    }).catch(()=>{if(active)setImage({key,url:''})})
    return()=>{active=false;if(objectUrl)URL.revokeObjectURL(objectUrl)}
  },[key])
  return image?.key===key&&image.url
    ?<img className="phone-album-image" src={image.url} alt={decorative?'':row.note||'相册照片'} loading={decorative?'lazy':'eager'}/>
    :<small>{image?.key===key?'原件暂不可用':'正在读取…'}</small>
}

type PhotoPatch=Parameters<typeof editAlbumPhoto>[2]

// 来源一行：谁存的、从哪来。助手自己存的图与他手动导入的分开标，
// 分享来的标明分享者。原图存入时整份复制独立保存（快照策略）。
export function albumSourceLine(row:AlbumPhoto){
  const kind=row.sourceKind||'import'
  const parts:string[]=[]
  if(kind==='shared')parts.push((row.sharedFromName||'另一位')+' 分享来的')
  else if(row.savedBy==='assistant')parts.push(kind==='generated'?'他自己生成的图，自己存的':kind==='attachment'?'他自己存的附件':'聊天里的图，他自己存的')
  else parts.push('你导入的')
  if(row.sourceSenderName&&kind!=='shared')parts.push('原图来自 '+row.sourceSenderName)
  // 作者标记（P1-7）：谁最后改的备注/状态与存入者不同才明说。
  if(row.editedBy==='user'&&row.savedBy==='assistant')parts.push('备注/状态最后由你改过')
  else if(row.editedBy==='assistant'&&row.savedBy==='user')parts.push('备注/状态最后由他改过')
  if(row.sourceAt)parts.push(localDayKey(row.sourceAt))
  return parts.join(' · ')
}

function PhotoDetails({row,mutate,onPurge}:{row:AlbumPhoto;mutate:(row:AlbumPhoto,patch:PhotoPatch)=>Promise<boolean>;onPurge:(row:AlbumPhoto)=>Promise<void>}){
  const [draft,setDraft]=useState<{note?:string;date?:string}>({})
  const [busy,setBusy]=useState(false),[saved,setSaved]=useState(false)
  const note=draft.note??row.note,date=draft.date??row.date
  async function save(patch:PhotoPatch){
    if(busy)return
    setBusy(true);setSaved(false)
    try{
      if(await mutate(row,patch)&&patch.note!==undefined){setDraft({note:patch.note.trim(),date:patch.date});setSaved(true)}
    }finally{setBusy(false)}
  }
  return <article className="album-photo-details" data-photo-id={row.id}>
    <figure className="album-photo-full"><AlbumImage row={row}/></figure>
    <small className="album-photo-source">{albumSourceLine(row)}。原图存入时整份复制独立保存，原消息删掉这张仍在。</small>
    {row.deletedAt?<div className="album-photo-trash">
      <time dateTime={row.date}>{row.date}</time>
      {row.note&&<p>{row.note}</p>}
      <div className="album-photo-actions">
        <button type="button" disabled={busy} onClick={()=>void save({trash:false})}>恢复照片</button>
        <button type="button" disabled={busy} onClick={async()=>{if(await confirmDialog({title:'彻底删除',message:'索引与原图一起清掉，不留快照，删了找不回来。'})){setBusy(true);try{await onPurge(row)}finally{setBusy(false)}}}}>彻底删除</button>
      </div>
    </div>:
      <form className="album-photo-form" onSubmit={event=>{event.preventDefault();void save({date,note})}}>
        <div className="album-photo-date"><span>照片日期</span><DateField ariaLabel="照片日期" value={date} onChange={next=>{setDraft(value=>({...value,date:next}));setSaved(false)}}/></div>
        <ExpandableTextarea fieldLabel="照片备注" fieldClassName="album-note-field" rows={3} maxLength={500} value={note} placeholder="写点想记下来的事…" onChange={event=>{setDraft(value=>({...value,note:event.target.value}));setSaved(false)}}/>
        <div className="album-photo-actions">
          <button type="button" disabled={busy} onClick={()=>void save({pinned:!row.pinned})}>{row.pinned?'取消置顶':'置顶'}</button>
          <button type="button" disabled={busy} onClick={async()=>{if(await confirmDialog({title:'移入回收站',message:'暂时从相册移出这张照片，可以在回收站恢复。'}))void save({trash:true})}}>移入回收站</button>
          <button type="submit" disabled={busy||!date}>保存备注</button>
        </div>
        {saved&&<small role="status">备注已保存。</small>}
      </form>}
  </article>
}

export function PhotoAlbum({person}:{person:string}){
  return <ScopedAlbum key={person} person={person}/>
}

function ScopedAlbum({person}:{person:string}){
  const [rows,setRows]=useState<AlbumPhoto[]>([]),[trash,setTrash]=useState(false),[error,setError]=useFailureNotice('相册'),[busy,setBusy]=useState(false)
  const [loading,setLoading]=useState(true),[selectedId,setSelectedId]=useState<string|null>(null)
  const file=useRef<HTMLInputElement>(null)
  const openTile=useRef<string|null>(null)
  const browseOrder=useRef<string[]>([])
  const grid=useRef<HTMLUListElement>(null)
  const detail=useRef<HTMLElement>(null)
  useEffect(()=>{
    let active=true,version=0
    const refresh=()=>{
      const ticket=++version
      void listAlbum(person).then(value=>{
        if(active&&ticket===version){setRows(value);setLoading(false)}
      }).catch(()=>{
        if(active&&ticket===version){setError('无法读取相册');setLoading(false)}
      })
    }
    const changed=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    window.addEventListener(ALBUM_UPDATED,changed)
    refresh()
    return()=>{active=false;window.removeEventListener(ALBUM_UPDATED,changed)}
  },[person])
  const visible=rows.filter(row=>!!row.deletedAt===trash)
  const available=new Map(visible.map(row=>[row.id,row] as const))
  const browseRows=selectedId?browseOrder.current.flatMap(id=>available.has(id)?[available.get(id)!]:[]):[]
  const selectedIndex=browseRows.findIndex(row=>row.id===selectedId)
  const selected=browseRows[selectedIndex]
  const closePhoto=()=>{
    setSelectedId(null)
    requestAnimationFrame(()=>Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('button[data-photo-id]')||[])
      .find(button=>button.dataset.photoId===openTile.current)?.focus({preventScroll:true}))
  }
  useEffect(()=>{
    if(!selected)return
    const handler=pushBackHandler(()=>{closePhoto();return true})
    return handler
  },[selected?.id])
  useEffect(()=>{if(selectedId)detail.current?.focus({preventScroll:true})},[selectedId])

  function browse(offset:number){
    const next=browseRows[selectedIndex+offset]
    if(next)setSelectedId(next.id)
  }
  return <section className="private-album" aria-label={trash?'相册回收站':'相册'}>
    <input ref={file} hidden type="file" aria-label="选取相册照片" accept="image/jpeg,image/png,image/webp,image/gif" multiple onChange={async event=>{
      const files=Array.from(event.currentTarget.files||[]);event.currentTarget.value=''
      if(!files.length)return
      setBusy(true);setError('')
      try{
        for(const image of files)await addAlbumPhoto(person,image,{savedBy:'user',editedBy:'user',sourceKind:'import'})
        setTrash(false)
      }catch(cause){setError(cause instanceof Error?cause.message:'无法导入照片')}
      finally{setBusy(false)}
    }}/>
    {error&&<p className="album-error" role="alert">{error}</p>}
    <small className="album-photo-source">他的相册，你串门浏览；导入、改备注、移回收站会标明是你动的。分享给另一位只能由他自己决定，这里没有分享入口。</small>
    {selected?<section className="album-browser" ref={detail} tabIndex={-1} aria-label="浏览照片" onKeyDown={event=>{
      if((event.target as HTMLElement).closest('input,textarea'))return
      if(event.key==='Escape'){event.preventDefault();event.stopPropagation();closePhoto()}
      if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();browse(event.key==='ArrowLeft'?-1:1)}
    }}>
      <div className="album-toolbar">
        <button type="button" onClick={closePhoto}><IconBack size={15}/>{trash?'返回回收站':'返回相册'}</button>
        <div className="album-pagination" aria-label="照片翻页">
          <button data-icon-action="" type="button" aria-label="上一张" disabled={selectedIndex===0} onClick={()=>browse(-1)}><IconBack size={13}/></button>
          <span role="status">{selectedIndex+1} / {browseRows.length}</span>
          <button data-icon-action="" type="button" aria-label="下一张" disabled={selectedIndex+1===browseRows.length} onClick={()=>browse(1)}><IconChevronRight size={13}/></button>
        </div>
      </div>
      <PhotoDetails key={selected.id} row={selected} mutate={async(row,patch)=>{
        setError('')
        try{
          await editAlbumPhoto(person,row.id,{...patch,editedBy:'user'})
          if(patch.trash!==undefined)closePhoto()
          return true
        }catch(cause){setError(cause instanceof Error?cause.message:'无法更新照片');return false}
      }} onPurge={async row=>{
        setError('')
        try{await purgeAlbumPhoto(person,row.id);closePhoto()}
        catch(cause){setError(cause instanceof Error?cause.message:'无法彻底删除照片')}
      }}/>
    </section>:<>
      <div className="album-toolbar">
        <span>{trash?'回收站':'照片'} · {visible.length} 张</span>
        <div>
          {!trash&&visible.length>0&&<button type="button" disabled={busy} onClick={()=>file.current?.click()}><IconPlus size={14}/>{busy?'正在导入…':'导入照片'}</button>}
          <button type="button" aria-pressed={trash} onClick={()=>{setSelectedId(null);setTrash(!trash)}}>{trash?'返回相册':'回收站'}</button>
        </div>
      </div>
      {loading?<p className="album-empty" role="status">正在读取相册…</p>:
        !visible.length?<div className="album-empty">
          <IconPhoto size={24}/>
          <b>{trash?'回收站为空':'还没有照片'}</b>
          {!trash&&<><span>从手机选一张照片放进来；聊天里的图、他自己生成的图，他也可以自己存进来。</span>
            <button type="button" disabled={busy} onClick={()=>file.current?.click()}><IconPlus size={14}/>{busy?'正在导入…':'导入照片'}</button></>}
        </div>:<ul className="album-grid" aria-label={trash?'回收站照片':'照片网格'} ref={grid}>
          {visible.map(row=><li key={row.id}>
            <button className="album-grid-tile" type="button" data-photo-id={row.id}
              aria-label={'查看 '+row.date+(row.note?' · '+row.note:'')} onClick={()=>{openTile.current=row.id;browseOrder.current=visible.map(item=>item.id);setSelectedId(row.id)}}>
              <span className="album-grid-thumb"><AlbumImage row={row} decorative/></span>
              <span className="album-grid-meta"><time dateTime={row.date}>{row.date}</time>{row.pinned&&!trash&&<small>置顶</small>}{row.savedBy==='assistant'&&<small>{row.sourceKind==='shared'?'分享来的':'他存的'}</small>}{row.editedBy==='user'&&row.savedBy==='assistant'&&<small>你改过</small>}</span>
              {row.note&&<span className="album-grid-note">{row.note}</span>}
            </button>
          </li>)}
        </ul>}
    </>}
  </section>
}
