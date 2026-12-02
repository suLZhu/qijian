import {useEffect,useRef,useState} from 'react'
import {addAlbumPhoto,albumAsset,ALBUM_UPDATED,editAlbumPhoto,listAlbum,type AlbumPhoto} from './albumStore.mjs'
import {confirmDialog} from './uiDialog'
import './PhoneSpace.css'

export function AlbumImage({row}:{row:AlbumPhoto}){
  const [url,setUrl]=useState('')
  useEffect(()=>{
    let active=true,objectUrl=''
    setUrl('')
    void albumAsset(row).then(blob=>{
      if(!active||!blob)return
      objectUrl=URL.createObjectURL(blob);setUrl(objectUrl)
    }).catch(()=>{})
    return()=>{active=false;if(objectUrl)URL.revokeObjectURL(objectUrl)}
  },[row.id,row.assistantId,row.digest])
  return url?<img className="phone-album-image" src={url} alt={row.note||'私人相册照片'}/>:<small>原件暂不可用</small>
}

function PhotoDetails({row,mutate}:{row:AlbumPhoto;mutate:(row:AlbumPhoto,patch:Parameters<typeof editAlbumPhoto>[2])=>Promise<void>}){
  const [note,setNote]=useState(row.note),[date,setDate]=useState(row.date),[busy,setBusy]=useState(false)
  const save=async(patch:Parameters<typeof editAlbumPhoto>[2])=>{
    if(busy)return
    setBusy(true)
    try{await mutate(row,patch)}finally{setBusy(false)}
  }
  return <article className="phone-album-entry">
    <AlbumImage row={row}/>
    {row.deletedAt?<><time>{row.date}</time><p>{row.note}</p><button disabled={busy} onClick={()=>void save({trash:false})}>恢复</button></>:
      <details><summary>{row.pinned?'置顶 · ':''}{row.date}{row.note?' · '+row.note.slice(0,24):''}</summary>
        <form onSubmit={event=>{event.preventDefault();void save({date,note})}}>
          <label>日期<input type="date" required value={date} onChange={event=>setDate(event.target.value)}/></label>
          <label>批注<textarea maxLength={500} value={note} onChange={event=>setNote(event.target.value)}/></label>
          <button disabled={busy||!date}>保存</button>
          <button type="button" disabled={busy} onClick={()=>void save({pinned:!row.pinned})}>{row.pinned?'取消置顶':'置顶'}</button>
          <button type="button" disabled={busy} onClick={async()=>{if(await confirmDialog({title:'移到回收站',message:'将这张照片暂时移出相册？'}))void save({trash:true})}}>移入回收站</button>
        </form>
      </details>}
  </article>
}

export function PhotoAlbum({person}:{person:string}){
  const [rows,setRows]=useState<AlbumPhoto[]>([]),[trash,setTrash]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const file=useRef<HTMLInputElement>(null)
  useEffect(()=>{
    let active=true,version=0
    const refresh=()=>{
      const ticket=++version
      void listAlbum(person).then(value=>{if(active&&ticket===version)setRows(value)}).catch(()=>{if(active)setError('无法读取相册')})
    }
    const changed=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    window.addEventListener(ALBUM_UPDATED,changed)
    refresh()
    return()=>{active=false;window.removeEventListener(ALBUM_UPDATED,changed)}
  },[person])
  const visible=rows.filter(row=>!!row.deletedAt===trash)
  return <section className="phone-space">
    <div className="phone-tools">
      <button type="button" disabled={busy} onClick={()=>file.current?.click()}>{busy?'正在导入…':'导入照片'}</button>
      <button type="button" aria-pressed={trash} onClick={()=>setTrash(!trash)}>{trash?'返回相册':'回收站'}</button>
      <input ref={file} hidden type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple onChange={async event=>{
        const files=Array.from(event.currentTarget.files||[]);event.currentTarget.value=''
        setBusy(true);setError('')
        try{
          for(const image of files)await addAlbumPhoto(person,image)
          setTrash(false)
        }catch(cause){setError(cause instanceof Error?cause.message:'无法导入照片')}
        finally{setBusy(false)}
      }}/>
    </div>
    {error&&<p role="alert">{error}</p>}
    {!visible.length&&<p>{trash?'回收站为空。':'还没有照片。'}</p>}
    {visible.map(row=><PhotoDetails key={row.id+':'+Boolean(row.deletedAt)} row={row} mutate={async(row,patch)=>{
      setError('')
      try{await editAlbumPhoto(person,row.id,patch)}catch(cause){setError(cause instanceof Error?cause.message:'无法更新照片')}
    }}/>)}
  </section>
}
