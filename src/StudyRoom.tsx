import {localDayKey} from './timeContext.mjs'
import {useEffect,useRef,useState,type ChangeEvent} from 'react'
import {IconBook,IconFolder,IconLock,IconPlus,IconShare} from './icons'
import {confirmDialog} from './uiDialog'
import {SelectField} from './ThemedFields'
import {ExpandableTextarea} from './ExpandableTextarea'
import {idbStateWarmed,readHeavyLocal,warmupIdbState,writeHeavyLocal} from './idbStateStore.mjs'
import {
  STUDY_KEY,STUDY_KINDS,STUDY_KIND_LABELS,STUDY_UPDATED,USER_READER_ID,
  decodeTextBytes,makeBook,mutateStudyState,normalizeStudyState,parseEpub,progressOf,
  splitTextToChapters,studyId,studyOf,visibleAnnotations,visibleReviews,
  type StudyAnnotation,type StudyBook,type StudyItem,type StudyState,
} from './studyRoom.mjs'
import './StudyRoom.css'

type Assistant={id:string;name:string}
const readerName=(assistants:Assistant[],id:string,userName='我')=>
  id===USER_READER_ID?userName:assistants.find(row=>row.id===id)?.name||id
const dateLabel=(iso:string)=>iso?localDayKey(iso):''

// 书房/共读状态：重键落盘（idbStateStore），损坏只读不覆盖，
// 未预热只读等预热（冷读空值派生写回会覆盖真数据，同小手机口径）。
function useStudyState(){
  const [loaded,setLoaded]=useState(()=>normalizeStudyState(readHeavyLocal(STUDY_KEY)))
  const [warmed,setWarmed]=useState(()=>idbStateWarmed())
  const [loadError,setLoadError]=useState('')
  const [retryTick,setRetryTick]=useState(0)
  const [notice,setNotice]=useState('')
  useEffect(()=>{
    let disposed=false
    const reload=()=>{
      const next=normalizeStudyState(readHeavyLocal(STUDY_KEY))
      if(next.broken){
        const raw=readHeavyLocal(STUDY_KEY)
        const backupKey=STUDY_KEY+'.corrupt-backup'
        if(raw&&!readHeavyLocal(backupKey))void writeHeavyLocal(backupKey,raw).catch(()=>{})
      }
      setLoaded(next)
    }
    const onUpdated=()=>reload()
    window.addEventListener(STUDY_UPDATED,onUpdated)
    if(idbStateWarmed()){
      setWarmed(true);setLoadError('');reload()
    }else{
      // 预热失败不装加载中：露原因 + 可重试（warmup 失败后再次调用
      // 会重新尝试），数据不丢、不拿空书房冒充。
      void warmupIdbState().then(status=>{
        if(disposed)return
        const ready=idbStateWarmed()
        setWarmed(ready)
        setLoadError(ready?'':(status?.error||'书房数据预热失败，暂时读不到'))
        reload()
      }).catch(error=>{
        if(disposed)return
        const ready=idbStateWarmed()
        setWarmed(ready)
        if(!ready)setLoadError('书房数据加载失败：'+(error instanceof Error?error.message:String(error)))
      })
      reload()
    }
    return()=>{disposed=true;window.removeEventListener(STUDY_UPDATED,onUpdated)}
  },[retryTick])
  const retry=()=>{setLoadError('');setRetryTick(tick=>tick+1)}
  const canWrite=warmed&&!loadError&&!loaded.broken
  const mutate=async(change:(state:StudyState)=>void,okMessage='')=>{
    if(loaded.broken){setNotice('书房/共读数据损坏：原文已保留在备份键，暂停改动，不会用空数据覆盖。');return false}
    if(loadError){setNotice('书房数据暂时读不到：'+loadError+'。请先重试加载，以免覆盖已有内容。');return false}
    if(!warmed){setNotice('书房数据正在加载，稍后再试，以免覆盖已有内容。');return false}
    try{
      await mutateStudyState({
        load:()=>{
          if(!idbStateWarmed())throw Error('书房数据尚未加载完毕，请稍后重试')
          return readHeavyLocal(STUDY_KEY)
        },
        save:async text=>{
          const status=await writeHeavyLocal(STUDY_KEY,text)
          if(status==='skipped-unwarmed'||status==='superseded')throw Error('书房数据未落盘，请重试')
          window.dispatchEvent(new CustomEvent(STUDY_UPDATED))
        },
      },change)
      if(okMessage)setNotice(okMessage)
      return true
    }catch(error){
      // 不回滚到旧 UI 快照：可能已有另一个事务成功写入。
      setLoaded(normalizeStudyState(readHeavyLocal(STUDY_KEY)))
      setNotice('没有保存成功：'+(error instanceof Error?error.message:String(error)))
      return false
    }
  }
  return {state:loaded.state,broken:loaded.broken,brokenStudies:loaded.brokenStudies,
    warmed,loadError,retry,canWrite,mutate,notice,setNotice}
}

// CSS-drawn books and lamp: decorative only, no image payload or hit area.
function StudyShelfIllustration(){
  return <div className="qj-study-art" aria-hidden="true">
    <i className="qj-study-lamp"/>
    <span className="qj-study-art-books"><i/><i/><i/><i/></span>
    <span className="qj-study-art-shelf"/>
  </div>
}

type ItemDraft={id:string|null;kind:string;title:string;body:string;folderId:string;tags:string}
const emptyDraft=():ItemDraft=>({id:null,kind:'diary',title:'',body:'',folderId:'',tags:''})

export function StudyRoom({owner,assistants,userName='我'}:{owner:string;assistants:Assistant[];userName?:string}){
  const {state,broken,brokenStudies,warmed,loadError,retry,canWrite,mutate,notice}=useStudyState()
  // 助手切换在顶栏右侧（与标题同行）：切换改 owner 并重挂载本组件，
  // 页面内不再占一行切换。selected 只认 owner。
  const selected=owner||assistants[0]?.id||''
  const [kindFilter,setKindFilter]=useState('')
  const [folderFilter,setFolderFilter]=useState('')
  const [query,setQuery]=useState('')
  const [openId,setOpenId]=useState<string|null>(null)
  const [draft,setDraft]=useState<ItemDraft|null>(null)
  const [folderName,setFolderName]=useState('')
  const scope=assistants.find(row=>row.id===selected)||assistants[0]
  if(!scope)return <p role="status">找不到这位助手的书房。</p>
  const scopeBroken=brokenStudies.includes(scope.id)
  const readable=warmed&&!loadError&&!broken&&!scopeBroken
  const study=readable?(state.studies[scope.id]||{folders:[],items:[]}):{folders:[],items:[]}
  const peer=assistants.find(row=>row.id!==scope.id)
  const items=study.items.filter(item=>
    (!kindFilter||item.kind===kindFilter)&&
    (!folderFilter||item.folderId===folderFilter)&&
    (!query||item.title.includes(query)||item.body.includes(query)))
  const open=study.items.find(item=>item.id===openId)
  const saveDraft=async()=>{
    if(!draft)return
    const now=new Date().toISOString()
    const ok=await mutate(next=>{
      const target=studyOf(next,scope.id)
      if(draft.folderId&&!target.folders.some(folder=>folder.id===draft.folderId))throw Error('文件夹已不存在，请重新选择')
      const tags=draft.tags.split(/[,，、\s]+/).map(tag=>tag.trim()).filter(Boolean)
      if(draft.id){
        const item=target.items.find(row=>row.id===draft.id)
        if(!item)throw Error('单件已不存在，请刷新后重试')
        Object.assign(item,{kind:draft.kind,title:draft.title.trim()||'无题',
          body:draft.body,folderId:draft.folderId||null,tags,updatedAt:now})
      }else{
        target.items.unshift({id:studyId('item'),kind:draft.kind,
          title:draft.title.trim()||'无题',body:draft.body,
          folderId:draft.folderId||null,tags,sharedTo:[],archived:false,
          createdAt:now,updatedAt:now})
      }
    },'已保存到'+scope.name+'的书房')
    if(ok)setDraft(null)
  }
  const toggleShare=async(item:StudyItem,target:string)=>{
    const share=!item.sharedTo.includes(target)
    if(share&&target!==USER_READER_ID&&!(await confirmDialog({
      title:'分享私人书房单件？',
      message:'将「'+item.title+'」从'+scope.name+'的书房分享给'+readerName(assistants,target,userName)+'，对方将能够阅读这件内容。其他单件仍保持私有。',
      confirmLabel:'确认分享',
    })))return
    await mutate(next=>{
      const row=studyOf(next,scope.id).items.find(entry=>entry.id===item.id)
      if(!row)throw Error('单件已不存在，请刷新后重试')
      if(share&&target!==USER_READER_ID&&row.updatedAt!==item.updatedAt)throw Error('单件内容已变化，请重新确认分享')
      row.sharedTo=share
        ?[...new Set([...row.sharedTo,target])]:row.sharedTo.filter(entry=>entry!==target)
      row.updatedAt=new Date().toISOString()
    })
  }
  const removeItem=async(item:StudyItem)=>{
    if(!await confirmDialog({title:'删掉这一件？',message:'「'+item.title+'」会从'+scope.name+'的书房里删除。',confirmLabel:'删除'}))return
    if(await mutate(next=>{
      const target=studyOf(next,scope.id)
      target.items=target.items.filter(row=>row.id!==item.id)
    },'已删除'))setOpenId(null)
  }
  const addFolder=async()=>{
    const name=folderName.trim()
    if(!name)return
    if(await mutate(next=>{studyOf(next,scope.id).folders.push(
      {id:studyId('folder'),name,createdAt:new Date().toISOString()})},'文件夹已建'))setFolderName('')
  }
  const shareLabel=(item:StudyItem)=>item.sharedTo.length
    ?'已分享给'+item.sharedTo.map(id=>readerName(assistants,id,userName)).join('、'):'未分享'
  return <section className="qj-study" aria-label="书房">
    <div className="qj-study-head">
      <div className="qj-study-head-copy">
        <small className="qj-study-kicker"><IconLock size={12}/> 藏书室</small>
        <span className="qj-study-title">{scope.name}的书房</span>
        {readable&&<span className="qj-study-tally">{study.items.length} 件收藏 · {study.folders.length} 个文件夹</span>}
        <button className="qj-study-new" type="button" disabled={!canWrite||scopeBroken} onClick={()=>{setDraft(emptyDraft());setOpenId(null)}}>
          <IconPlus size={15}/> 新单件</button>
      </div>
      <StudyShelfIllustration/>
    </div>
    <p className="qj-study-note">两人书房默认不互开，未分享的单件对方读不到；你在这里分区查看。单件可分享给你或对方。</p>
    {broken&&<p role="alert" className="qj-study-alert">书房/共读数据损坏：原文已保留，暂停改动，不会用空书房覆盖。</p>}
    {!broken&&scopeBroken&&<p role="alert" className="qj-study-alert">{scope.name}的书房数据形状损坏：原文已隔离保留，暂停读写，不会用空书房覆盖；另一间书房与共读不受影响。</p>}
    {loadError?<p role="alert" className="qj-study-alert">书房暂时读不到（不是空书房）：{loadError}。数据还在原处，没有被覆盖。
      <button type="button" onClick={retry}>重试加载</button></p>
    :!warmed&&<p role="status" className="qj-study-note">书房数据加载中…</p>}
    {!readable?null:draft?<form className="qj-study-form" onSubmit={event=>{event.preventDefault();void saveDraft()}}>
      <label>标题<input maxLength={200} value={draft.title}
        onChange={e=>setDraft({...draft,title:e.currentTarget.value})}/></label>
      <div className="qj-study-form-row">
        <label>类型<SelectField ariaLabel="类型" value={draft.kind}
          options={STUDY_KINDS.map(kind=>({value:kind,label:STUDY_KIND_LABELS[kind]}))}
          onChange={kind=>setDraft({...draft,kind})}/></label>
        <label>文件夹<SelectField ariaLabel="文件夹" value={draft.folderId}
          options={[{value:'',label:'书房根目录'},
            ...study.folders.map(folder=>({value:folder.id,label:folder.name}))]}
          onChange={folderId=>setDraft({...draft,folderId})}/></label>
      </div>
      <label>标签（逗号分隔）<input maxLength={200} value={draft.tags}
        onChange={e=>setDraft({...draft,tags:e.currentTarget.value})}/></label>
      <ExpandableTextarea fieldLabel="正文" value={draft.body} rows={8}
        onChange={e=>setDraft({...draft,body:e.currentTarget.value})}/>
      <div className="qj-study-actions">
        <button type="button" onClick={()=>setDraft(null)}>取消</button>
        <button type="submit" disabled={!canWrite}>保存</button>
      </div>
    </form>:open?<article className="qj-study-detail">
      <div className="qj-study-actions">
        <button type="button" onClick={()=>setOpenId(null)}>返回列表</button>
        <button type="button" disabled={!canWrite} onClick={()=>setDraft({
          id:open.id,kind:open.kind,title:open.title,body:open.body,
          folderId:open.folderId||'',tags:open.tags.join('，')})}>编辑</button>
        <button type="button" disabled={!canWrite} onClick={()=>void removeItem(open)}>删除</button>
      </div>
      <h2>{open.title}</h2>
      <p className="qj-study-meta">{STUDY_KIND_LABELS[open.kind]||open.kind}
        {open.folderId?' · '+(study.folders.find(f=>f.id===open.folderId)?.name||'文件夹'):''}
        {' · '}{dateLabel(open.updatedAt)}{open.archived?' · 已归档':''} · {shareLabel(open)}</p>
      {!!open.tags.length&&<p className="qj-study-tags">{open.tags.map(tag=><span key={tag}>{tag}</span>)}</p>}
      <div className="qj-study-body">{open.body||'（还没有正文）'}</div>
      <div className="qj-study-share">
        <span><IconShare size={15}/> 分享这一件</span>
        <button type="button" disabled={!canWrite} aria-pressed={open.sharedTo.includes(USER_READER_ID)}
          onClick={()=>void toggleShare(open,USER_READER_ID)}>
          {open.sharedTo.includes(USER_READER_ID)?'已分享给'+userName+'（点取消）':'分享给'+userName}</button>
        {peer&&<button type="button" disabled={!canWrite} aria-pressed={open.sharedTo.includes(peer.id)}
          onClick={()=>void toggleShare(open,peer.id)}>
          {open.sharedTo.includes(peer.id)?'已分享给'+peer.name+'（点取消）':'分享给'+peer.name}</button>}
      </div>
    </article>:<>
      <div className="qj-study-filters" role="group" aria-label="按类型过滤">
        <button type="button" aria-pressed={!kindFilter} onClick={()=>setKindFilter('')}>全部</button>
        {STUDY_KINDS.map(kind=><button type="button" key={kind}
          aria-pressed={kindFilter===kind} onClick={()=>setKindFilter(kindFilter===kind?'':kind)}>
          {STUDY_KIND_LABELS[kind]}</button>)}
      </div>
      <div className="qj-study-filters" role="group" aria-label="按文件夹过滤">
        <button type="button" aria-pressed={!folderFilter} onClick={()=>setFolderFilter('')}>所有文件夹</button>
        {study.folders.map(folder=><button type="button" key={folder.id}
          aria-pressed={folderFilter===folder.id}
          onClick={()=>setFolderFilter(folderFilter===folder.id?'':folder.id)}>
          <IconFolder size={14}/> {folder.name}</button>)}
      </div>
      <div className="qj-study-folder-add">
        <input aria-label="新文件夹名" placeholder="新文件夹名" maxLength={80} value={folderName}
          onChange={e=>setFolderName(e.currentTarget.value)}/>
        <button type="button" disabled={!canWrite||!folderName.trim()} onClick={()=>void addFolder()}>建文件夹</button>
        {folderFilter&&<button type="button" disabled={!canWrite} onClick={async()=>{
          const folder=study.folders.find(row=>row.id===folderFilter)
          if(!folder)return
          if(!await confirmDialog({title:'删掉文件夹？',message:'「'+folder.name+'」里的单件会保留在书房根目录。',confirmLabel:'删除'}))return
          if(await mutate(next=>{
            const target=studyOf(next,scope.id)
            target.folders=target.folders.filter(row=>row.id!==folder.id)
            for(const item of target.items)if(item.folderId===folder.id)item.folderId=null
          },'文件夹已删'))setFolderFilter('')
        }}>删当前文件夹</button>}
      </div>
      <input className="qj-study-search" aria-label="搜索书房" placeholder="搜标题或正文"
        value={query} onChange={e=>setQuery(e.currentTarget.value)}/>
      {items.length?<ul className="qj-study-list qj-study-private-list">{items.map(item=><li key={item.id} data-study-kind={item.kind}>
        <button type="button" onClick={()=>setOpenId(item.id)}>
          <span className="qj-study-cover" aria-hidden="true"><IconBook size={16}/></span>
          <span className="qj-study-item-main"><b>{item.title}</b>
            <small>{item.body.replace(/\s+/g,' ').trim().slice(0,80)||'（无正文）'}</small></span>
          <span className="qj-study-item-side">
            <small>{STUDY_KIND_LABELS[item.kind]||item.kind} · {dateLabel(item.updatedAt)}</small>
            <small>{item.sharedTo.length?shareLabel(item):<><IconLock size={12}/> 未分享</>}</small>
          </span>
        </button>
      </li>)}</ul>:<p className="qj-study-empty">{scope.name}的书房还空着。日记、灵感、草稿、作品、愿望都可以放进来，他自己也会用工具往里写。</p>}
    </>}
    {notice&&<p role="status" className="qj-study-notice">{notice}</p>}
  </section>
}

type BookDraft={title:string;author:string;note:string;text:string}
export function CoreadRoom({assistants,userName='我'}:{assistants:Assistant[];userName?:string}){
  const {state,broken,warmed,loadError,retry,canWrite,mutate,notice,setNotice}=useStudyState()
  const [openBookId,setOpenBookId]=useState<string|null>(null)
  const [chapterIndex,setChapterIndex]=useState(0)
  const [tab,setTab]=useState<'annotations'|'reviews'>('annotations')
  const [adding,setAdding]=useState(false)
  const [draft,setDraft]=useState<BookDraft>({title:'',author:'',note:'',text:''})
  const [importing,setImporting]=useState(false)
  const [revealed,setRevealed]=useState<Set<string>>(new Set())
  const [noteText,setNoteText]=useState('')
  const [noteQuote,setNoteQuote]=useState('')
  const [noteVisibility,setNoteVisibility]=useState<'public'|'private'>('public')
  const [replyTo,setReplyTo]=useState<string|null>(null)
  const [reviewKind,setReviewKind]=useState<'review'|'note'>('review')
  const [reviewTitle,setReviewTitle]=useState('')
  const [reviewText,setReviewText]=useState('')
  const fileRef=useRef<HTMLInputElement>(null)
  const book=state.shelf.books.find(row=>row.id===openBookId)
  const myProgress=book?progressOf(state,book.id,USER_READER_ID):null
  const openBook=(row:StudyBook)=>{
    const progress=progressOf(state,row.id,USER_READER_ID)
    setOpenBookId(row.id)
    setChapterIndex(Math.min(progress.chapterIndex,row.chapters.length-1))
    setTab('annotations');setReplyTo(null);setNotice('')
  }
  const gotoChapter=async(index:number)=>{
    if(!book)return
    const next=Math.max(0,Math.min(index,book.chapters.length-1))
    setChapterIndex(next)
    await mutate(state2=>{
      if(!state2.shelf.books.some(row=>row.id===book.id))throw Error('这本书已下架，请刷新后重试')
      const key=book.id+'::'+USER_READER_ID
      const prev=progressOf(state2,book.id,USER_READER_ID)
      state2.shelf.progress[key]={bookId:book.id,readerId:USER_READER_ID,
        chapterIndex:next,offset:0,
        finishedAt:next===book.chapters.length-1?prev.finishedAt:null,
        updatedAt:new Date().toISOString()}
    })
  }
  const shelve=async(bookInput:StudyBook)=>{
    const ok=await mutate(next=>{next.shelf.books.unshift(bookInput)},
      '已上架《'+bookInput.title+'》，共 '+bookInput.chapters.length+' 章')
    if(ok){setAdding(false);setDraft({title:'',author:'',note:'',text:''})}
    return ok
  }
  const shelvePaste=async()=>{
    try{
      const chapters=splitTextToChapters(draft.text,draft.title.trim()||'正文')
      await shelve(makeBook({title:draft.title,author:draft.author,source:'paste',
        addedBy:USER_READER_ID,note:draft.note,chapters}))
    }catch(error){setNotice(error instanceof Error?error.message:'上架失败')}
  }
  const importFile=async(event:ChangeEvent<HTMLInputElement>)=>{
    const file=event.currentTarget.files?.[0]
    event.currentTarget.value=''
    if(!file)return
    setImporting(true)
    try{
      const bytes=new Uint8Array(await file.arrayBuffer())
      const fallbackTitle=file.name.replace(/\.(txt|epub)$/i,'')
      if(/\.epub$/i.test(file.name)){
        const parsed=await parseEpub(bytes)
        await shelve(makeBook({title:draft.title.trim()||parsed.title,
          author:draft.author.trim()||parsed.author,source:'epub',
          addedBy:USER_READER_ID,note:draft.note,chapters:parsed.chapters}))
      }else{
        const text=decodeTextBytes(bytes)
        const chapters=splitTextToChapters(text,fallbackTitle)
        await shelve(makeBook({title:draft.title.trim()||fallbackTitle,
          author:draft.author,source:'txt',addedBy:USER_READER_ID,
          note:draft.note,chapters}))
      }
    }catch(error){
      setNotice('导入失败：'+(error instanceof Error?error.message:String(error)))
    }finally{setImporting(false)}
  }
  const removeBook=async(row:StudyBook)=>{
    if(!await confirmDialog({title:'下架这本书？',
      message:'《'+row.title+'》连同三人的进度、批注、书评一起删除。',confirmLabel:'下架'}))return
    if(await mutate(next=>{
      next.shelf.books=next.shelf.books.filter(entry=>entry.id!==row.id)
      next.shelf.annotations=next.shelf.annotations.filter(entry=>entry.bookId!==row.id)
      next.shelf.reviews=next.shelf.reviews.filter(entry=>entry.bookId!==row.id)
      for(const key of Object.keys(next.shelf.progress))
        if(next.shelf.progress[key].bookId===row.id)delete next.shelf.progress[key]
    },'已下架'))setOpenBookId(null)
  }
  const addAnnotation=async()=>{
    if(!book||!noteText.trim())return
    const parent=replyTo?state.shelf.annotations.find(row=>row.id===replyTo):null
    const now=new Date().toISOString()
    const ok=await mutate(next=>{
      if(!next.shelf.books.some(row=>row.id===book.id))throw Error('这本书已下架，请刷新后重试')
      const currentParent=replyTo?next.shelf.annotations.find(row=>row.id===replyTo&&row.bookId===book.id):null
      if(replyTo&&(!currentParent||(currentParent.visibility==='private'&&currentParent.authorId!==USER_READER_ID)))throw Error('批注已不存在或无法回复')
      next.shelf.annotations.push({id:studyId('note'),bookId:book.id,
        authorId:USER_READER_ID,
        chapterIndex:currentParent?currentParent.chapterIndex:chapterIndex,
        offset:currentParent?currentParent.offset:0,
        quote:noteQuote.trim().slice(0,500),text:noteText.trim(),
        visibility:currentParent?currentParent.visibility:noteVisibility,
        replyTo:currentParent?currentParent.id:null,createdAt:now,updatedAt:now})
    },parent?'已回复':noteVisibility==='private'?'已写下私密批注（只有你能看）':'已写下公开批注')
    if(ok){setNoteText('');setNoteQuote('');setReplyTo(null)}
  }
  const addReview=async()=>{
    if(!book||!reviewText.trim())return
    const now=new Date().toISOString()
    const ok=await mutate(next=>{
      if(!next.shelf.books.some(row=>row.id===book.id))throw Error('这本书已下架，请刷新后重试')
      const progress=progressOf(next,book.id,USER_READER_ID)
      next.shelf.reviews.unshift({id:studyId('review'),bookId:book.id,
        authorId:USER_READER_ID,kind:reviewKind,title:reviewTitle.trim(),
        text:reviewText.trim(),
        chapterIndex:progress.chapterIndex,offset:progress.offset,
        createdAt:now,updatedAt:now})
    },reviewKind==='review'?'书评已写好':'读书笔记已记下')
    if(ok){setReviewTitle('');setReviewText('')}
  }
  const progressLabel=(row:StudyBook,readerId:string)=>{
    const progress=progressOf(state,row.id,readerId)
    if(progress.finishedAt)return readerName(assistants,readerId,userName)+' 已读完'
    if(!progress.updatedAt)return readerName(assistants,readerId,userName)+' 还没开始'
    return readerName(assistants,readerId,userName)+' 读到第 '+(progress.chapterIndex+1)+' 章'
  }
  const annotations=book?visibleAnnotations(state,book.id,USER_READER_ID):[]
  const chapterAnnotations=annotations.filter(row=>row.chapterIndex===chapterIndex)
  const renderAnnotation=(row:StudyAnnotation)=>{
    const masked=row.masked&&!revealed.has(row.id)
    const full=masked?null:state.shelf.annotations.find(entry=>entry.id===row.id)
    return <li key={row.id} className={row.replyTo?'qj-coread-reply':undefined}>
      <p className="qj-coread-meta">{readerName(assistants,row.authorId,userName)}
        {' · 第 '+(row.chapterIndex+1)+' 章'}
        {row.visibility==='private'?' · 私密':''}
        {row.replyTo?' · 回复':''} · {dateLabel(row.createdAt)}</p>
      {masked?<button type="button" className="qj-coread-masked"
        onClick={()=>setRevealed(prev=>new Set(prev).add(row.id))}>
        <IconLock size={14}/> 这条批注在你还没读到的位置，已遮蔽防剧透。点这里展开。</button>
      :<>
        {full?.quote&&<blockquote>{full.quote}</blockquote>}
        <p>{full?.text}</p>
        <div className="qj-study-actions">
          <button type="button" disabled={!canWrite}
            onClick={()=>{setReplyTo(row.id);setTab('annotations')}}>回复</button>
          {row.authorId===USER_READER_ID&&<button type="button" disabled={!canWrite}
            onClick={async()=>{
              if(!await confirmDialog({title:'删掉这条批注？',message:'它的回复也会一起删。',confirmLabel:'删除'}))return
              await mutate(next=>{
                next.shelf.annotations=next.shelf.annotations.filter(
                  entry=>entry.id!==row.id&&entry.replyTo!==row.id)
              },'批注已删')
            }}>删除</button>}
        </div>
      </>}
    </li>
  }
  return <section className="qj-study qj-coread" aria-label="共读小屋">
    <div className="qj-study-head">
      <div className="qj-study-head-copy">
        <small className="qj-study-kicker"><IconBook size={13}/> 共同书架</small>
        <span className="qj-study-title">共读小屋</span>
        {warmed&&!loadError&&!broken&&<span className="qj-study-tally">{state.shelf.books.length} 本书 · 各自慢慢读</span>}
        {!book&&<button className="qj-study-new" type="button" disabled={!canWrite}
          onClick={()=>setAdding(value=>!value)}><IconPlus size={15}/> 上架一本书</button>}
      </div>
      <StudyShelfIllustration/>
    </div>
    <p className="qj-study-note">三人共同书架，各自独立进度与批注；未读到进度的公开批注与书评/笔记默认遮蔽防剧透，自己写的全可见。</p>
    {broken&&<p role="alert" className="qj-study-alert">书房/共读数据损坏：原文已保留，暂停改动，不会用空书架覆盖。</p>}
    {loadError?<p role="alert" className="qj-study-alert">共读数据暂时读不到（不是空书架）：{loadError}。数据还在原处，没有被覆盖。
      <button type="button" onClick={retry}>重试加载</button></p>
    :!warmed&&<p role="status" className="qj-study-note">共读数据加载中…</p>}
    {!(warmed&&!loadError&&!broken)?null:book?<article className="qj-coread-reader">
      <div className="qj-study-actions">
        <button type="button" onClick={()=>setOpenBookId(null)}>返回书架</button>
        <button type="button" disabled={!canWrite} onClick={()=>void removeBook(book)}>下架</button>
      </div>
      <h2>《{book.title}》{book.author&&<small> {book.author}</small>}</h2>
      <p className="qj-study-meta">
        {[USER_READER_ID,...assistants.map(row=>row.id)]
          .map(id=>progressLabel(book,id)).join(' · ')}
      </p>
      <div className="qj-coread-chapterbar">
        <button type="button" disabled={chapterIndex<=0}
          onClick={()=>void gotoChapter(chapterIndex-1)}>上一章</button>
        <SelectField ariaLabel="选择章节" value={String(chapterIndex)}
          options={book.chapters.map((chapter,index)=>({
            value:String(index),
            label:/^第.+[章节回卷]/.test(chapter.title)?chapter.title
              :'第 '+(index+1)+' 章 · '+chapter.title}))}
          onChange={value=>void gotoChapter(Number(value))}/>
        <button type="button" disabled={chapterIndex>=book.chapters.length-1}
          onClick={()=>void gotoChapter(chapterIndex+1)}>下一章</button>
      </div>
      <h3>{book.chapters[chapterIndex]?.title}</h3>
      <div className="qj-coread-text">
        {(book.chapters[chapterIndex]?.text||'').split(/\n{2,}/)
          .map((paragraph,index)=><p key={index}>{paragraph}</p>)}
      </div>
      <div className="qj-coread-chapterbar">
        <button type="button" disabled={chapterIndex<=0}
          onClick={()=>void gotoChapter(chapterIndex-1)}>上一章</button>
        {chapterIndex<book.chapters.length-1
          ?<button type="button" onClick={()=>void gotoChapter(chapterIndex+1)}>读下一章</button>
          :<button type="button" disabled={!canWrite||!!myProgress?.finishedAt}
            onClick={()=>void mutate(next=>{
              if(!next.shelf.books.some(row=>row.id===book.id))throw Error('这本书已下架，请刷新后重试')
              const last=book.chapters.length-1
              next.shelf.progress[book.id+'::'+USER_READER_ID]={
                bookId:book.id,readerId:USER_READER_ID,chapterIndex:last,
                offset:book.chapters[last].text.length,
                finishedAt:new Date().toISOString(),updatedAt:new Date().toISOString()}
            },'已标记读完，批注不再遮蔽')}>
            {myProgress?.finishedAt?'已读完':'标记读完'}</button>}
      </div>
      <div className="qj-study-filters" role="tablist" aria-label="批注与书评">
        <button type="button" role="tab" aria-pressed={tab==='annotations'}
          onClick={()=>setTab('annotations')}>批注（{annotations.length}）</button>
        <button type="button" role="tab" aria-pressed={tab==='reviews'}
          onClick={()=>setTab('reviews')}>书评/笔记（{state.shelf.reviews.filter(r=>r.bookId===book.id).length}）</button>
      </div>
      {tab==='annotations'?<>
        {chapterAnnotations.length
          ?<ul className="qj-coread-notes">{chapterAnnotations.map(renderAnnotation)}</ul>
          :<p className="qj-study-empty">这一章还没有批注。</p>}
        {annotations.some(row=>row.chapterIndex!==chapterIndex)&&<>
          <h4>其他章节的批注</h4>
          <ul className="qj-coread-notes">
            {annotations.filter(row=>row.chapterIndex!==chapterIndex).map(renderAnnotation)}
          </ul>
        </>}
        <form className="qj-study-form" onSubmit={event=>{event.preventDefault();void addAnnotation()}}>
          <span>{replyTo?'回复批注':'在第 '+(chapterIndex+1)+' 章写批注'}</span>
          {!replyTo&&<label>引原文（可选）<input maxLength={500} value={noteQuote}
            onChange={e=>setNoteQuote(e.currentTarget.value)}/></label>}
          <ExpandableTextarea fieldLabel="批注" value={noteText} rows={3}
            onChange={e=>setNoteText(e.currentTarget.value)}/>
          <div className="qj-study-actions">
            {!replyTo&&<SelectField ariaLabel="批注可见性" value={noteVisibility}
              options={[{value:'public',label:'公开批注'},{value:'private',label:'私密（只有我能看）'}]}
              onChange={value=>setNoteVisibility(value==='private'?'private':'public')}/>}
            {replyTo&&<button type="button" onClick={()=>setReplyTo(null)}>取消回复</button>}
            <button type="submit" disabled={!canWrite||!noteText.trim()}>写下</button>
          </div>
        </form>
      </>:<>
        {visibleReviews(state,book.id,USER_READER_ID).length
          ?<ul className="qj-coread-notes">{visibleReviews(state,book.id,USER_READER_ID)
            .map(row=>{
              const masked=row.masked&&!revealed.has(row.id)
              const full=masked?null:state.shelf.reviews.find(entry=>entry.id===row.id)
              return <li key={row.id}>
              <p className="qj-coread-meta">{readerName(assistants,row.authorId,userName)}
                {' · '}{row.kind==='review'?'书评':'读书笔记'} · {dateLabel(row.createdAt)}</p>
              {masked?<button type="button" className="qj-coread-masked"
                onClick={()=>setRevealed(prev=>new Set(prev).add(row.id))}>
                <IconLock size={14}/> 这篇写在你还没读到的进度之后，已遮蔽防剧透。点这里展开。</button>
              :<>
                {full?.title&&<h4>{full.title}</h4>}
                <div className="qj-study-body">{full?.text}</div>
                {row.authorId===USER_READER_ID&&<div className="qj-study-actions">
                  <button type="button" disabled={!canWrite} onClick={async()=>{
                    if(!await confirmDialog({title:'删掉这一篇？',message:full?.title||'无题',confirmLabel:'删除'}))return
                    await mutate(next=>{
                      next.shelf.reviews=next.shelf.reviews.filter(entry=>entry.id!==row.id)
                    },'已删除')
                  }}>删除</button>
                </div>}
              </>}
            </li>})}</ul>
          :<p className="qj-study-empty">还没有书评或读书笔记。</p>}
        <form className="qj-study-form" onSubmit={event=>{event.preventDefault();void addReview()}}>
          <div className="qj-study-form-row">
            <label>类型<SelectField ariaLabel="类型" value={reviewKind}
              options={[{value:'review',label:'书评'},{value:'note',label:'读书笔记'}]}
              onChange={value=>setReviewKind(value==='note'?'note':'review')}/></label>
            <label>标题<input maxLength={200} value={reviewTitle}
              onChange={e=>setReviewTitle(e.currentTarget.value)}/></label>
          </div>
          <ExpandableTextarea fieldLabel="正文" value={reviewText} rows={4}
            onChange={e=>setReviewText(e.currentTarget.value)}/>
          <div className="qj-study-actions">
            <button type="submit" disabled={!canWrite||!reviewText.trim()}>写下</button>
          </div>
        </form>
      </>}
    </article>:<>
      {adding&&<form className="qj-study-form" onSubmit={event=>{event.preventDefault();void shelvePaste()}}>
        <label>书名<input maxLength={200} value={draft.title}
          onChange={e=>setDraft({...draft,title:e.currentTarget.value})}/></label>
        <div className="qj-study-form-row">
          <label>作者<input maxLength={120} value={draft.author}
            onChange={e=>setDraft({...draft,author:e.currentTarget.value})}/></label>
          <label>推荐语<input maxLength={500} value={draft.note}
            onChange={e=>setDraft({...draft,note:e.currentTarget.value})}/></label>
        </div>
        <div className="qj-study-actions">
          <button type="button" disabled={!canWrite||importing}
            onClick={()=>fileRef.current?.click()}>
            {importing?'导入中…':'导入 txt / epub 文件'}</button>
          <input ref={fileRef} type="file" accept=".txt,.epub,text/plain,application/epub+zip"
            hidden aria-label="导入 txt 或 epub" onChange={event=>void importFile(event)}/>
        </div>
        <ExpandableTextarea fieldLabel="或粘贴正文上架（自动分章）" value={draft.text} rows={6}
          onChange={e=>setDraft({...draft,text:e.currentTarget.value})}/>
        <div className="qj-study-actions">
          <button type="button" onClick={()=>setAdding(false)}>取消</button>
          <button type="submit" disabled={!canWrite||!draft.text.trim()}>粘贴上架</button>
        </div>
      </form>}
      {state.shelf.books.length?<ul className="qj-study-list qj-coread-shelf">{state.shelf.books.map(row=><li key={row.id}>
        <button type="button" onClick={()=>openBook(row)}>
          <span className="qj-study-cover" aria-hidden="true"><IconBook size={16}/></span>
          <span className="qj-study-item-main"><b>《{row.title}》{row.author?' · '+row.author:''}</b>
            <small>{row.note||('共 '+row.chapters.length+' 章 · '+row.totalChars+' 字')}</small>
            <small>{[USER_READER_ID,...assistants.map(a=>a.id)]
              .map(id=>progressLabel(row,id)).join(' · ')}</small></span>
          <span className="qj-study-item-side">
            <small>{row.chapters.length} 章</small>
            <small>{state.shelf.annotations.filter(a=>a.bookId===row.id).length} 条批注</small>
          </span>
        </button>
      </li>)}</ul>:<p className="qj-study-empty">共同书架还空着。导入一本 txt/epub，或粘贴正文上架，三个人一起读。</p>}
    </>}
    {notice&&<p role="status" className="qj-study-notice">{notice}</p>}
  </section>
}
