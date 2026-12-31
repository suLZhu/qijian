import {useCallback,useEffect,useRef,useState,type CSSProperties} from 'react'
import {IconHeart,IconSparkles} from './icons'
import {idbStateWarmed,readHeavyLocal,warmupIdbState,writeHeavyLocal} from './idbStateStore.mjs'
import {
  CANDY_KEY,CANDY_SHAPE_LABELS,CANDY_UPDATED,DECOR_KIND_LABELS,
  cabinetWidgetView,emptyCabinet,jarCandies,jarFillLevel,normalizeCandyState,randomCandy,unjarredCandies,
  type Candy,type CandyCabinet as Cabinet,type CandyJar,type CabinetDecoration,
} from './candyCabinet.mjs'
import './CandyCabinet.css'

type Assistant={id:string;name:string}
export type CandyChatTarget={owner:string;conversationId:string;messageId:string;source:'private'|'group'}

// 糖果柜状态：重键落盘，损坏只读不覆盖，未预热只读等预热（同书房口径）。
// 预热失败绝不标已加载：warmed 只认 idbStateWarmed() 真值，失败露
// loadError + 可重试，真空柜与读不到严格分清，不显示假「柜子还空着」。
// 界面是用户串门浏览：只读，不改柜子、不通知 AI——装修收藏都是他自己的事。
function useCandyState(){
  const [loaded,setLoaded]=useState(()=>normalizeCandyState(readHeavyLocal(CANDY_KEY)))
  const [warmed,setWarmed]=useState(()=>idbStateWarmed())
  const [loadError,setLoadError]=useState('')
  const reload=useCallback(()=>{
    const next=normalizeCandyState(readHeavyLocal(CANDY_KEY))
    if(next.broken){
      const raw=readHeavyLocal(CANDY_KEY)
      const backupKey=CANDY_KEY+'.corrupt-backup'
      if(raw&&!readHeavyLocal(backupKey))void writeHeavyLocal(backupKey,raw).catch(()=>{})
    }
    setLoaded(next)
  },[])
  // 预热失败必须明说原因并可重试：resolve 不等于成功，看 status.ok。
  const retry=useCallback(()=>{
    setLoadError('')
    void warmupIdbState().then(status=>{
      const ready=idbStateWarmed()
      setWarmed(ready)
      setLoadError(ready?'':(status?.error||'糖果柜数据预热失败，暂时读不到'))
      reload()
    }).catch(error=>{
      const ready=idbStateWarmed()
      setWarmed(ready)
      if(!ready)setLoadError('糖果柜数据加载失败：'+(error instanceof Error?error.message:String(error)))
      reload()
    })
  },[reload])
  useEffect(()=>{
    window.addEventListener(CANDY_UPDATED,reload)
    if(idbStateWarmed()){setWarmed(true);setLoadError('');reload()}
    else{retry();reload()}
    return()=>window.removeEventListener(CANDY_UPDATED,reload)
  },[reload,retry])
  return {state:loaded.state,broken:loaded.broken,brokenCabinets:loaded.brokenCabinets,
    warmed,loadError,retry}
}

const dateTimeLabel=(iso:string)=>{
  if(!iso)return ''
  const date=new Date(iso)
  if(Number.isNaN(date.getTime()))return iso.slice(0,16).replace('T',' ')
  const pad=(n:number)=>String(n).padStart(2,'0')
  return date.getFullYear()+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate())+
    ' '+pad(date.getHours())+':'+pad(date.getMinutes())
}

// 一颗包着糖纸的糖：两头拧结 + 中间糖身，花纹/颜色/形状全来自配置。
export function WrappedCandy({candy,small=false}:{candy:Pick<Candy,'shape'|'wrapper'>;small?:boolean}){
  const style={'--candy-color':candy.wrapper.color} as CSSProperties
  return <span className={'qj-candy-piece'+(small?' is-small':'')} style={style} aria-hidden="true">
    <i className="qj-candy-twist is-left"/>
    <i className={'qj-candy-body is-'+candy.shape+' pattern-'+candy.wrapper.pattern}/>
    <i className="qj-candy-twist is-right"/>
  </span>
}

// 玻璃罐：盖子/丝带/标签/罐形按配置，透明见糖，糖随颗数渐满。
export function JarVisual({jar,candies,big=false}:{jar:CandyJar;candies:Candy[];big?:boolean}){
  const shown=candies.slice(0,big?36:18)
  const columns=big?4:3
  const rows=Math.max(1,Math.ceil(shown.length/columns))
  const style={
    '--jar-tint':jar.appearance.glassTint||'transparent',
    '--jar-accent':jar.appearance.accentColor||'var(--accent-color)',
    '--jar-fill':String(Math.round(jarFillLevel(candies.length)*100))+'%',
  } as CSSProperties
  return <span className={'qj-candy-jar is-'+jar.appearance.shape+(big?' is-big':'')} style={style}>
    <i className="qj-candy-jar-lid" aria-hidden="true"/>
    {jar.appearance.ribbon&&<i className="qj-candy-jar-ribbon" aria-hidden="true"/>}
    <span className="qj-candy-jar-glass">
      <span className="qj-candy-jar-fill" aria-hidden="true">
        {shown.map((candy,index)=>{
          const row=Math.floor(index/columns),col=index%columns
          const rowSize=Math.min(columns,shown.length-row*columns)
          const style={
            '--pile-x':(50+(col-(rowSize-1)/2)*(big?22:27))+'%',
            '--pile-y':(rows===1?0:row/(rows-1)*78)+'%',
            '--pile-angle':([-16,12,-7,22,-25,5,15][index%7])+'deg',
          } as CSSProperties
          return <span className="qj-candy-piled-piece" key={candy.id} style={style}>
            <WrappedCandy candy={candy} small={!big}/>
          </span>
        })}
      </span>
      <i className="qj-candy-jar-shine" aria-hidden="true"/>
      {(jar.appearance.label||jar.name)&&
        <span className="qj-candy-jar-label">{jar.appearance.label||jar.name}</span>}
    </span>
  </span>
}

function DecorationVisual({row}:{row:CabinetDecoration}){
  const style=row.color?{'--decor-color':row.color} as CSSProperties:undefined
  return <span className={'qj-candy-decor is-'+row.kind+' size-'+row.size} style={style}
    title={row.label||DECOR_KIND_LABELS[row.kind]||'小物'} aria-hidden="true">
    <i/><i/><i/>
  </span>
}

function CabinetScene({cabinet,onOpenJar,mini=false}:{
  cabinet:Cabinet;onOpenJar?:(jar:CandyJar)=>void;mini?:boolean
}){
  const shelves=[...cabinet.shelves].sort((a,b)=>a.order-b.order)
  const shownShelves=mini?shelves.slice(0,2):shelves
  return <div className={'qj-candy-cabinet'+(mini?' is-mini':'')}
    data-material={cabinet.decor.material} data-wallpaper={cabinet.decor.wallpaper}
    data-lighting={cabinet.decor.lighting}
    style={cabinet.decor.frameColor?{'--cab-frame':cabinet.decor.frameColor} as CSSProperties:undefined}>
    <div className="qj-candy-cabinet-top" aria-hidden="true">
      <i/><i/><i/>
    </div>
    <div className="qj-candy-cabinet-inner">
      {shownShelves.map(shelf=>{
        const jars=cabinet.jars.filter(jar=>!jar.trashedAt&&jar.shelfId===shelf.id)
        const decors=cabinet.decorations.filter(row=>row.shelfId===shelf.id)
        const items=[
          ...jars.map(jar=>({key:'jar-'+jar.id,position:jar.position,jar,decor:null as CabinetDecoration|null})),
          ...decors.map(decor=>({key:'decor-'+decor.id,position:decor.position,jar:null as CandyJar|null,decor})),
        ].sort((a,b)=>a.position-b.position)
        return <div className="qj-candy-shelf" key={shelf.id}>
          <div className="qj-candy-shelf-row">
            {items.map(item=>item.jar
              ? (onOpenJar
                ? <button type="button" key={item.key} className="qj-candy-jar-button"
                    aria-label={'打开糖罐 '+item.jar.name+'，'+jarCandies(cabinet,item.jar.id).length+' 颗糖'}
                    onClick={()=>onOpenJar(item.jar!)}>
                    <JarVisual jar={item.jar} candies={jarCandies(cabinet,item.jar.id)}/>
                    <small>{item.jar.name}</small>
                  </button>
                : <span key={item.key} className="qj-candy-jar-static">
                    <JarVisual jar={item.jar} candies={jarCandies(cabinet,item.jar.id)}/>
                    {!mini&&<small>{item.jar.name}</small>}
                  </span>)
              : <DecorationVisual key={item.key} row={item.decor!}/>)}
          </div>
          <div className="qj-candy-shelf-board" aria-hidden="true">
            {shelf.name&&<span>{shelf.name}</span>}
          </div>
        </div>
      })}
    </div>
    <div className="qj-candy-cabinet-base" aria-hidden="true"/>
  </div>
}

// 桌面组件：同步显示柜/罐/糖数，默认不露背面感想，也不露原文。
export function CandyCabinetWidget({owner,ownerName,onOpen}:{
  owner:string;ownerName:string;onOpen:()=>void
}){
  const {state,broken,brokenCabinets,warmed,loadError}=useCandyState()
  const ownerBroken=brokenCabinets.includes(owner)
  const readable=warmed&&!loadError&&!broken&&!ownerBroken
  const cabinet=broken||ownerBroken?emptyCabinet():(state.cabinets[owner]||emptyCabinet())
  const view=cabinetWidgetView(cabinet)
  const status=!readable
    ? (loadError?'柜子暂时读不到，点开重试'
      : broken||ownerBroken?'柜子数据损坏，原文已保留'
      : '柜子加载中…')
    : view.totalCandies?view.jars.length+' 罐 · '+view.totalCandies+' 颗糖'+(view.unjarredCount?'（还没进罐 '+view.unjarredCount+' 颗）':'')
    : view.jars.length?view.jars.length+' 罐 · 0 颗糖':'柜子还空着'
  return <button type="button" className="qj-candy-widget" onClick={onOpen}
    aria-label={ownerName+'的糖果柜，'+status}>
    <span className="qj-candy-widget-head"><IconHeart size={15}/>{ownerName}的糖果柜</span>
    {(readable||view.jars.length>0||view.totalCandies>0)&&<CabinetScene cabinet={cabinet} mini/>}
    <small>{status}</small>
  </button>
}

export function CandyCabinet({owner,assistants,onOpenChat,messageExists,userName='我'}:{
  owner:string;assistants:Assistant[];userName?:string
  onOpenChat?:(target:CandyChatTarget)=>void
  messageExists?:(target:CandyChatTarget)=>boolean
}){
  const {state,broken,brokenCabinets,warmed,loadError,retry}=useCandyState()
  // 助手切换在顶栏右侧（与标题同行）：切换改 owner 并重挂载本组件，
  // 页面内不再占一行切换。selected 只认 owner。
  const selected=owner||assistants[0]?.id||''
  const [openJarId,setOpenJarId]=useState<string|null>(null)
  const [openCandyId,setOpenCandyId]=useState<string|null>(null)
  const [unwrapped,setUnwrapped]=useState(false)
  const [flipped,setFlipped]=useState(false)
  const [notice,setNotice]=useState('')
  const [phase,setPhase]=useState<'idle'|'drawing'|'unwrapping'>('idle')
  const [drawingCandy,setDrawingCandy]=useState<Candy|null>(null)
  const animationTimer=useRef<ReturnType<typeof setTimeout>|null>(null)
  const cancelMotion=()=>{
    if(animationTimer.current!==null)clearTimeout(animationTimer.current)
    animationTimer.current=null
  }
  useEffect(()=>()=>{if(animationTimer.current!==null)clearTimeout(animationTimer.current)},[])
  const animateThen=(duration:number,done:()=>void)=>{
    cancelMotion()
    if(window.matchMedia('(prefers-reduced-motion: reduce)').matches){done();return}
    animationTimer.current=setTimeout(()=>{animationTimer.current=null;done()},duration)
  }
  const scope=assistants.find(row=>row.id===selected)||assistants[0]
  if(!scope)return <p role="status">找不到这位助手的糖果柜。</p>
  const ownerBroken=brokenCabinets.includes(scope.id)
  const readable=warmed&&!loadError&&!broken&&!ownerBroken
  const cabinet=broken||ownerBroken?emptyCabinet():(state.cabinets[scope.id]||emptyCabinet())
  const liveJars=cabinet.jars.filter(jar=>!jar.trashedAt)
  const liveCandies=cabinet.candies.filter(candy=>!candy.trashedAt)
  const looseCandies=unjarredCandies(cabinet)
  const trashCount=cabinet.jars.filter(jar=>jar.trashedAt).length+
    cabinet.candies.filter(candy=>candy.trashedAt).length
  const openJar=liveJars.find(jar=>jar.id===openJarId)
  const openCandy=liveCandies.find(candy=>candy.id===openCandyId)
  // 读不到且手里没有任何真数据时整页只报状态，不渲染空柜装真空；
  // 已有真数据（缓存先到）时照常显示，不因预热未完把柜子藏掉。
  const pickCandy=(candy:Candy)=>{
    cancelMotion();setPhase('idle');setDrawingCandy(null);setOpenCandyId(candy.id);setUnwrapped(false);setFlipped(false);setNotice('')
  }
  const touchRandom=()=>{
    if(phase!=='idle')return
    const candy=randomCandy(cabinet,{jarId:openJar?.id||null})
    if(!candy){setNotice(openJar?'这个罐子还空着，摸了个空。':'柜子里还没有糖，摸了个空。');return}
    if(!candy.jarId){pickCandy(candy);return}
    setOpenJarId(candy.jarId)
    setOpenCandyId(null);setUnwrapped(false);setFlipped(false);setNotice('')
    setDrawingCandy(candy);setPhase('drawing')
    animateThen(680,()=>pickCandy(candy))
  }
  const targetOf=(candy:Candy):CandyChatTarget=>({
    owner:scope.id,conversationId:candy.snapshot.conversationId,
    messageId:candy.snapshot.messageId,source:candy.snapshot.source,
  })
  const backToCabinet=()=>{cancelMotion();setPhase('idle');setDrawingCandy(null);setOpenJarId(null);setOpenCandyId(null);setUnwrapped(false);setFlipped(false)}
  const unwrapCandy=()=>{
    if(phase!=='idle')return
    setPhase('unwrapping')
    animateThen(540,()=>{setUnwrapped(true);setPhase('idle')})
  }

  return <section className="qj-candy" aria-label={scope.name+'的糖果柜'}>
    <div className="qj-candy-head">
      <span><IconHeart size={17}/>{scope.name}的糖果柜</span>
      <span className="qj-candy-head-actions">
        {readable&&<small>{liveJars.length} 罐 · {liveCandies.length} 颗糖</small>}
        <button type="button" disabled={!readable||phase!=='idle'} onClick={touchRandom}><IconSparkles size={14}/>随机摸一颗</button>
      </span>
    </div>
    {broken&&<p role="alert" className="qj-candy-alert">
      糖果柜数据损坏：原文已保留在备份键，暂停改动，不会用空柜子覆盖。</p>}
    {!broken&&ownerBroken&&<p role="alert" className="qj-candy-alert">
      {scope.name}的糖果柜数据形状损坏：原文已隔离保留，暂停读写，不会用空柜子覆盖；另一位的柜子不受影响。</p>}
    {loadError?<p role="alert" className="qj-candy-alert">
      糖果柜暂时读不到（不是空柜子）：{loadError}。数据还在原处，没有被覆盖。
      <button type="button" onClick={retry}>重试加载</button></p>
    :!warmed&&<p role="status" className="qj-candy-note">糖果柜正在加载…</p>}
    {notice&&<p role="status" className="qj-candy-note">{notice}</p>}

    {!readable&&liveJars.length===0&&liveCandies.length===0?null:openCandy?(()=>{
      const jar=liveJars.find(row=>row.id===openCandy.jarId)
      const target=targetOf(openCandy)
      const exists=messageExists?messageExists(target):true
      return <div className="qj-candy-unwrap">
        <div className="qj-candy-actions">
          <button type="button" onClick={()=>{cancelMotion();setPhase('idle');setOpenCandyId(null);setUnwrapped(false);setFlipped(false)}}>
            {jar?'回「'+jar.name+'」':'回柜子'}</button>
          <button type="button" disabled={phase!=='idle'} onClick={touchRandom}>再摸一颗</button>
        </div>
        {!unwrapped?<div className={'qj-candy-wrapped-view'+(phase==='unwrapping'?' is-unwrapping':'')}>
          <WrappedCandy candy={openCandy}/>
          <p>{openCandy.flavor||CANDY_SHAPE_LABELS[openCandy.shape]||'一颗糖'}
            {jar?' · 在「'+jar.name+'」里':''}</p>
          <button type="button" className="qj-candy-primary" disabled={phase!=='idle'} onClick={unwrapCandy}>拆开糖纸</button>
          <small>拆开看看，糖不会被吃掉，也不会通知他。</small>
        </div>:<div className={'qj-candy-paper'+(flipped?' is-flipped':'')}>
          <div className="qj-candy-paper-inner">
            <article className="qj-candy-paper-face is-front" aria-hidden={flipped}>
              <small className="qj-candy-paper-kicker">糖纸正面 · 原话</small>
              <p className="qj-candy-paper-text">{openCandy.snapshot.text}</p>
              <footer>
                <span>{openCandy.snapshot.senderName||(openCandy.snapshot.role==='user'?userName:scope.name)}</span>
                {openCandy.snapshot.at&&<span>{dateTimeLabel(openCandy.snapshot.at)}</span>}
                <span>{openCandy.snapshot.source==='group'?'三人群聊':openCandy.snapshot.conversationTitle||'私聊'}</span>
              </footer>
            </article>
            <article className="qj-candy-paper-face is-back" aria-hidden={!flipped}>
              <small className="qj-candy-paper-kicker">糖纸背面 · {scope.name}的感想</small>
              {openCandy.note.trim()
                ? <p className="qj-candy-paper-text">{openCandy.note}</p>
                : <p className="qj-candy-paper-empty">背面没有写感想。</p>}
              {openCandy.notes.map((row,index)=>
                <div className="qj-candy-paper-addendum" key={index}>
                  <p>{row.text}</p><small>补记 · {dateTimeLabel(row.at)}</small>
                </div>)}
              <footer><span>{openCandy.flavor}</span>
                <span>{dateTimeLabel(openCandy.createdAt)} 做成糖</span></footer>
            </article>
          </div>
          <div className="qj-candy-actions">
            <button type="button" onClick={()=>setFlipped(value=>!value)}>
              {flipped?'翻回正面':'翻到背面看感想'}</button>
            {exists&&onOpenChat
              ? <button type="button" onClick={()=>onOpenChat(target)}>回原聊天</button>
              : <span className="qj-candy-deleted">原消息已删除，糖纸上的快照还留着。</span>}
          </div>
        </div>}
      </div>
    })():openJar?<div className="qj-candy-jar-view">
      <div className="qj-candy-actions">
        <button type="button" onClick={backToCabinet}>回柜子</button>
        <button type="button" disabled={phase!=='idle'} onClick={touchRandom}>从这个罐里摸一颗</button>
      </div>
      <div className={'qj-candy-jar-stage'+(phase==='drawing'?' is-drawing':'')}>
        <div className="qj-candy-jar-display">
          <JarVisual jar={openJar} candies={jarCandies(cabinet,openJar.id)} big/>
          {phase==='drawing'&&drawingCandy&&<span className="qj-candy-roll" aria-hidden="true"><WrappedCandy candy={drawingCandy}/></span>}
        </div>
        <div className="qj-candy-jar-meta">
          <h2>{openJar.name}</h2>
          {openJar.theme&&<p>{openJar.theme}</p>}
          <small>
            {openJar.appearance.material} · {openJar.appearance.lid}
            {openJar.appearance.ribbon?' · '+openJar.appearance.ribbon:''}
            {' · '}{jarCandies(cabinet,openJar.id).length} 颗糖
          </small>
        </div>
      </div>
      {jarCandies(cabinet,openJar.id).length
        ? <div className="qj-candy-pieces" aria-label="罐子里的糖">
            {jarCandies(cabinet,openJar.id).map(candy=>
              <button type="button" key={candy.id} className="qj-candy-piece-button"
                aria-label={'一颗'+(candy.flavor||CANDY_SHAPE_LABELS[candy.shape]||'糖')}
                disabled={phase!=='idle'} onClick={()=>pickCandy(candy)}>
                <WrappedCandy candy={candy}/>
                <small>{candy.flavor||CANDY_SHAPE_LABELS[candy.shape]}</small>
              </button>)}
          </div>
        : <p className="qj-candy-note">这个罐子还空着。</p>}
    </div>:<>
      <CabinetScene cabinet={cabinet} onOpenJar={jar=>{setOpenJarId(jar.id);setNotice('')}}/>
      {looseCandies.length>0&&<div className="qj-candy-loose">
        <h2>还没进罐的糖 · {looseCandies.length} 颗</h2>
        <div className="qj-candy-pieces" aria-label="还没进罐的糖">
          {looseCandies.map(candy=>
            <button type="button" key={candy.id} className="qj-candy-piece-button"
              aria-label={'一颗还没进罐的'+(candy.flavor||CANDY_SHAPE_LABELS[candy.shape]||'糖')}
              disabled={phase!=='idle'} onClick={()=>pickCandy(candy)}>
              <WrappedCandy candy={candy}/>
              <small>{candy.flavor||CANDY_SHAPE_LABELS[candy.shape]}</small>
            </button>)}
        </div>
      </div>}
      {liveJars.length===0&&liveCandies.length===0
        ? <p className="qj-candy-note">柜子还空着——两层空层板，没有罐子也没有糖。
            第一罐、第一颗都等{scope.name}自己来，装修摆放也都是他的事。</p>
        : liveJars.length===0
        ? <p className="qj-candy-note">还没有罐子，{liveCandies.length} 颗糖先放在柜子里，点一颗可以拆开看。</p>
        : <p className="qj-candy-note">
            {cabinet.decor.material}柜 · {cabinet.decor.wallpaper}壁纸 · {cabinet.decor.lighting}
            {cabinet.decor.note?' · '+cabinet.decor.note:''}。点一个罐子放大看。</p>}
      {trashCount>0&&<p className="qj-candy-note">回收站里有 {trashCount} 件，由{scope.name}自己恢复或彻底删掉。</p>}
    </>}
  </section>
}
