import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react'
import {buildSandboxContainer,clampInlineHeight,createSandboxFloodGate,parseSandboxMessage,planCommandFlush,sandboxStateKey,SANDBOX_CHANNEL,SANDBOX_MAX_INLINE_HEIGHT,widgetHttpsUrl} from './sandboxCard.mjs'
import {centralSet} from './centralWriteGate.mjs'
import {openExternalUrl,openWidgetBrowser} from './nativeSystem.mjs'
import {alertDialog,confirmDialog} from './uiDialog'
import {IconClose,IconExpand,IconRefresh} from './icons'
import './SandboxCard.css'

// 真沙盒宿主：聊天 HTML 预览与自定义微件共用。iframe 只给 allow-scripts
// （不透明源，碰不到聊天数据/密钥/localStorage），CSP 禁外网。高度由桥
// 上报、整体展开无框内滚动，超高裁切+全屏入口；主题经消息下发不重载。
type SandboxRequest=(op:'context'|'get'|'set',key?:string,value?:unknown)=>Promise<unknown>
type Prepared={html:string;styles:{css:string;media:string}[];scripts:{code:string;type:string}[];links:string[];bodyClass:string;bodyStyle:string;title:string}

// 作者标记清洗：普通网页写法原样保留（onclick/script/style/input/svg/img），
// 只剥能逃出沙盒的东西——嵌套框架、meta/base/link、外链资源、表单 action；
// https 链接换成序号按钮，宿主确认后才打开，卡片运行时拿不到 URL。
function prepareSandboxMarkup(source:string):Prepared{
  const doc=new DOMParser().parseFromString(String(source||''),'text/html')
  const title=doc.title?.trim().slice(0,60)||''
  const styles:{css:string;media:string}[]=[]
  for(const node of [...doc.querySelectorAll('style')]){
    const type=node.getAttribute('type')?.trim().toLowerCase()
    if(!type||type==='text/css')styles.push({css:node.textContent||'',media:node.getAttribute('media')||''})
    node.remove()
  }
  const scripts:{code:string;type:string}[]=[]
  for(const node of [...doc.querySelectorAll('script')]){
    const type=(node.getAttribute('type')||'').trim().toLowerCase()
    if(!node.hasAttribute('src')&&(!type||['text/javascript','module','application/json','text/plain','text/template'].includes(type)))
      scripts.push({code:node.textContent||'',type})
    node.remove()
  }
  for(const node of [...doc.querySelectorAll('iframe,object,embed,base,meta,link,frame,frameset,applet,title')])node.remove()
  for(const node of [...doc.querySelectorAll('[data-widget-link]')])node.removeAttribute('data-widget-link')
  const links:string[]=[]
  for(const node of [...doc.querySelectorAll('a[href],button[data-open-url]')]){
    const raw=node.getAttribute(node.localName==='a'?'href':'data-open-url')
    if(node.localName==='a'&&raw?.startsWith('#')){node.removeAttribute('target');continue}
    const url=widgetHttpsUrl(raw)
    if(!url||links.length>=24){
      node.removeAttribute('href');node.removeAttribute('target');node.removeAttribute('data-open-url')
      continue
    }
    const button=doc.createElement('button')
    for(const attr of ['id','class','style','aria-label','title','disabled'])
      if(node.hasAttribute(attr))button.setAttribute(attr,node.getAttribute(attr)!)
    button.type='button'
    button.setAttribute('data-widget-link',String(links.length))
    links.push(url)
    button.append(...node.childNodes)
    node.replaceWith(button)
  }
  for(const node of [...doc.body.querySelectorAll('*')]){
    for(const attr of ['action','formaction','ping'])node.removeAttribute(attr)
    for(const attr of ['src','poster','background']){
      const value=node.getAttribute(attr)
      if(value&&!/^(data:|blob:|#)/i.test(value.trim()))node.removeAttribute(attr)
    }
    if(node.localName!=='a'){
      for(const attr of ['href','xlink:href']){
        const value=node.getAttribute(attr)
        if(value&&!value.trim().startsWith('#'))node.removeAttribute(attr)
      }
    }
  }
  return {html:doc.body.innerHTML,styles,scripts,links,
    bodyClass:doc.body.className||'',bodyStyle:doc.body.getAttribute('style')||'',title}
}

const THEME_TOKENS:Record<string,string>={ink:'text-primary',surface:'bg-surface',panel:'surface-elevated',
  accent:'accent-color',line:'border-color',field:'bg-subtle',muted:'text-secondary',radius:'radius-control'}
function readTheme(root:Element,standalone:boolean):Record<string,string>{
  const css=getComputedStyle(root)
  const vars:Record<string,string>={}
  for(const [key,alias] of Object.entries(THEME_TOKENS)){
    const value=(css.getPropertyValue('--'+key)||css.getPropertyValue('--'+alias)).trim()
    if(value&&value!=='transparent'){vars['--'+key]=value;vars['--'+alias]=value}
  }
  const divider=css.getPropertyValue('--divider-color').trim()
  if(divider)vars['--divider-color']=divider
  vars['--font-family']=css.fontFamily
  if(standalone)vars['--widget-page-background']='transparent'
  const bg=vars['--bg-surface']||''
  const hex=bg.match(/^#([0-9a-f]{6})$/i),rgb=bg.match(/^rgba?\((\d+)[,\s]+(\d+)[,\s]+(\d+)/)
  const lum=hex?(.2126*parseInt(hex[1].slice(0,2),16)+.7152*parseInt(hex[1].slice(2,4),16)+.0722*parseInt(hex[1].slice(4,6),16))
    :rgb?.slice(1).reduce((sum,v,i)=>sum+Number(v)*[.2126,.7152,.0722][i],0)
  vars['--scheme']=lum!==undefined&&lum<125?'dark':'light'
  return vars
}

const heightCache=new Map<string,number>()

// 死循环隔离：卡片挂载即登记武装名单。原生看门狗判定页面冻死并重载后，
// JS 消费重载标记，把上一代武装中的卡先暂停（点运行才跑），防重载即再冻。
// 普通重开/手动刷新无标记，不误伤。
const BOOT_ID=crypto.randomUUID()
const ARMED_KEY='ai-home.sandboxArmed'
const armedCards=new Map<string,{at:number;count:number}>()
let suspectKeys:Set<string>|null=null
let lastArmPersist=0
function persistArmed(force=false){
  const now=Date.now()
  if(!force&&now-lastArmPersist<3000)return
  lastArmPersist=now
  try{centralSet(localStorage,ARMED_KEY,JSON.stringify({boot:BOOT_ID,cards:Object.fromEntries([...armedCards].map(([key,value])=>[key,value.at]))}))}catch{/* 名单写失败只丢隔离，不挡卡片 */}
}
function loadSuspects():Set<string>{
  if(suspectKeys)return suspectKeys
  suspectKeys=new Set()
  try{
    const bridge=(window as {AiHomeBars?:{consumeWatchdogReload?:()=>boolean}}).AiHomeBars
    const raw=JSON.parse(localStorage.getItem(ARMED_KEY)||'null')
    if(bridge?.consumeWatchdogReload?.()&&raw&&raw.boot!==BOOT_ID&&raw.cards){
      const now=Date.now()
      for(const [key,at] of Object.entries(raw.cards))
        if(typeof at==='number'&&now-at<15*60*1000)suspectKeys.add(key)
    }
  }catch{/* 无桥/名单损坏：不隔离 */}
  return suspectKeys
}

type SandboxCardProps={
  title?:string
  html:string;css?:string;js?:string
  realtime?:boolean
  fill?:boolean
  onRequest?:SandboxRequest
  loadInitialState:()=>Record<string,unknown>
  onRealtime?:(message:{event:string;clickId:number;id:number;action?:string;state:unknown;cardRunId:string})=>void
  commands?:unknown[]
  className?:string
}

export function SandboxCard(props:SandboxCardProps){
  const {html,css='',js='',realtime=false}=props
  const contentKey=useMemo(()=>JSON.stringify([html,css,js,realtime]),[html,css,js,realtime])
  const prepared=useMemo(()=>prepareSandboxMarkup(html),[html])
  const host=useRef<HTMLElement>(null)
  const frame=useRef<HTMLIFrameElement>(null)
  const [generation,setGeneration]=useState(0)
  const token=useMemo(()=>crypto.randomUUID(),[contentKey,generation])
  const armKey=useMemo(()=>sandboxStateKey('',contentKey),[contentKey])
  const [height,setHeight]=useState(()=>heightCache.get(armKey)||180)
  const [capped,setCapped]=useState(false)
  const [errors,setErrors]=useState<string[]>([])
  const [blocked,setBlocked]=useState<string|null>(null)
  const [dead,setDead]=useState(false)
  const [paused,setPaused]=useState(()=>loadSuspects().has(armKey))
  const [armedKey,setArmedKey]=useState<string|null>(null)
  const [fullscreen,setFullscreen]=useState(false)
  const [fill,setFill]=useState(props.fill===true)
  const readyRef=useRef(false)
  const beatRef=useRef(0)
  const visibleRef=useRef(true)
  const callbacks=useRef(props)
  callbacks.current=props
  const fullscreenRef=useRef(fullscreen)
  fullscreenRef.current=fullscreen

  // 内容变化 = 新卡：重置高度/错误/熔断，旧代 token 作废。
  useEffect(()=>{setHeight(heightCache.get(armKey)||180);setCapped(false);setErrors([]);setBlocked(null);setDead(false);readyRef.current=false;beatRef.current=Date.now()},[contentKey,armKey])

  useLayoutEffect(()=>{
    if(props.fill!==undefined){setFill(props.fill);return}
    const el=host.current
    setFill(!!el?.closest('.phone-open-widget,.phone-widget')&&!el?.closest('.chat-widget'))
  },[props.fill])

  const send=useCallback((message:Record<string,unknown>)=>{
    frame.current?.contentWindow?.postMessage({channel:SANDBOX_CHANNEL,token,...message},'*')
  },[token])

  // 主题：初值同步读根变量进文档，之后 scope 变化经消息下发，不重载卡片。
  const initialTheme=useMemo(()=>readTheme(document.documentElement,false),[])
  useLayoutEffect(()=>{
    const el=host.current
    if(!el)return
    const root=el.closest('.assistant-theme-scope')||el.closest('.qj-preview')||document.documentElement
    const standalone=!!el.closest('.phone-open-widget')
    const push=()=>send({kind:'theme',vars:readTheme(root,standalone)})
    pushThemeRef.current=push
    push()
    const observer=new MutationObserver(push)
    for(const node of new Set([root,el.closest('.qj-preview'),document.documentElement]))
      if(node)observer.observe(node,{attributes:true,attributeFilter:['style','class','data-theme','data-home-scene-theme']})
    return ()=>observer.disconnect()
  },[send])

  useEffect(()=>{send({kind:'mode',mode:fullscreen?'fullscreen':'inline'})},[fullscreen,send])
  useEffect(()=>{
    if(!fullscreen)return
    const onKey=(event:KeyboardEvent)=>{if(event.key==='Escape')setFullscreen(false)}
    window.addEventListener('keydown',onKey)
    return ()=>window.removeEventListener('keydown',onKey)
  },[fullscreen])

  // 宿主指令队列（realtime widget_update）逐条转发进卡；ready 前到达的
  // 在 ready 时按序补发，两条指令同批到达也不丢前一条。
  // generation/contentKey 是游标边界：卡重载或内容更新后新一代没收到
  // 过旧指令，按 key 重发最新状态（planCommandFlush），不丢状态。
  const pushThemeRef=useRef<(()=>void)|null>(null)
  const commandsRef=useRef<unknown[]>([])
  const sentCommandsRef=useRef(0)
  const commandBoundaryRef=useRef('')
  const flushCommands=useCallback(()=>{
    if(!readyRef.current)return
    const boundary=contentKey+':'+generation
    const plan=planCommandFlush(commandsRef.current,sentCommandsRef.current,
      commandBoundaryRef.current!==boundary)
    commandBoundaryRef.current=boundary
    sentCommandsRef.current=plan.sentCount
    for(const command of plan.send)send({kind:'command',command})
  },[send,contentKey,generation])
  useEffect(()=>{
    commandsRef.current=props.commands||[]
    if(sentCommandsRef.current>commandsRef.current.length)sentCommandsRef.current=0
    flushCommands()
  },[props.commands,flushCommands])

  // 每一代 iframe 都从同一宿主桶读取最新已落盘状态；普通重渲染/主题
  // 或全屏切换不重新生成文档，不打断正在执行的脚本。
  const srcDoc=useMemo(()=>buildSandboxContainer({
    prepared,css,js,token,theme:initialTheme,
    initialState:callbacks.current.loadInitialState(),realtime,
  }),[prepared,css,js,token,initialTheme,realtime])

  useEffect(()=>{
    let active=true,askingLink=false
    const gate=createSandboxFloodGate()
    let pendingHeight:number|null=null,heightTimer=0
    const applyHeight=(value:number)=>{
      const next=clampInlineHeight(value)
      heightCache.delete(armKey);heightCache.set(armKey,next)
      if(heightCache.size>100)heightCache.delete(heightCache.keys().next().value!)
      setHeight(next);setCapped(value>SANDBOX_MAX_INLINE_HEIGHT)
    }
    const listen=(event:MessageEvent)=>{
      const target=frame.current?.contentWindow
      if(!target)return
      const message=parseSandboxMessage(event,target,token)
      if(!message)return
      // 心跳不计洪泛、永不丢（活跃动画卡不被误判死循环）；height
      // 限频但尾随最新值，其余消息才走总量闸。
      const verdict=gate.admit(message.kind)
      if(verdict==='drop')return
      beatRef.current=Date.now()
      if(verdict==='height-throttled'&&message.kind==='height'){
        pendingHeight=message.height
        if(!heightTimer)heightTimer=window.setTimeout(()=>{
          heightTimer=0
          if(active&&pendingHeight!==null){applyHeight(pendingHeight);pendingHeight=null}
        },120)
        return
      }
      switch(message.kind){
        case 'ready':
          readyRef.current=true
          pushThemeRef.current?.()
          flushCommands()
          send({kind:'mode',mode:fullscreenRef.current?'fullscreen':'inline'})
          break
        case 'heartbeat': break
        case 'height': pendingHeight=null;applyHeight(message.height);break
        case 'error':
          setErrors(old=>old.includes(message.message)?old:[...old,message.message].slice(-3))
          break
        case 'blocked': setBlocked(message.message);break
        case 'fullscreen': setFullscreen(true);break
        case 'link':{
          const url=prepared.links[message.index]
          if(!url||askingLink)break
          askingLink=true
          void confirmDialog({title:'打开外部网页',message:url,confirmLabel:'在浏览器打开'})
            .then(confirmed=>{
              if(!active||!confirmed)return
              if(openWidgetBrowser(url)||openExternalUrl(url))return
              const anchor=document.createElement('a')
              anchor.href=url;anchor.target='_blank';anchor.rel='noopener noreferrer';anchor.click()
            })
            .catch(()=>{if(active)void alertDialog('无法打开外部网页，请在浏览器手动打开。')})
            .finally(()=>{askingLink=false})
          break}
        case 'dialog':{
          const done=(value:unknown)=>{if(active)send({kind:'dialog-result',id:message.id,value})}
          if(message.dialog==='alert')void alertDialog(message.message).then(()=>done(undefined),()=>done(undefined))
          else if(message.dialog==='confirm')
            void confirmDialog({title:'卡片确认',message:message.message}).then(done,()=>done(false))
          else done(null)
          break}
        case 'request':{
          const respond=(ok:boolean,value:unknown)=>{if(active)send({kind:'response',id:message.id,ok,...(ok?{value}:{error:String(value)})})}
          const handler=callbacks.current.onRequest
          if(!handler){respond(false,'此卡没有宿主数据通道');break}
          void handler(message.op,message.key,message.value)
            .then(value=>respond(true,value),error=>respond(false,error instanceof Error?error.message:'请求失败'))
          break}
        case 'realtime': callbacks.current.onRealtime?.({...message,cardRunId:token});break
      }
    }
    window.addEventListener('message',listen)
    return ()=>{active=false;window.clearTimeout(heightTimer);window.removeEventListener('message',listen)}
  },[token,contentKey,armKey,prepared.links,send,flushCommands])

  // 武装登记：挂载登记、卸载注销；心跳节拍顺带刷新名单时间。
  useLayoutEffect(()=>{
    if(paused||dead){setArmedKey(null);return}
    // 先真正登记再挂载 iframe；相同卡同时出现时一个卸载不抹掉另一个。
    const current=armedCards.get(armKey)
    armedCards.set(armKey,{at:Date.now(),count:(current?.count||0)+1});persistArmed(true)
    setArmedKey(armKey)
    const timer=setInterval(()=>{const row=armedCards.get(armKey);if(row){row.at=Date.now();persistArmed()}},5000)
    return ()=>{clearInterval(timer);const row=armedCards.get(armKey);if(row&&--row.count<=0)armedCards.delete(armKey);persistArmed(true)}
  },[armKey,paused,dead])

  // 死循环熔断（进程隔离时）：可见时心跳停 >7s 判定卡死，卸载 iframe。
  // 同进程冻死由原生看门狗重载 + 上面的隔离名单兜底。
  useEffect(()=>{
    const el=host.current
    if(!el||dead)return
    const observer=new IntersectionObserver(entries=>{visibleRef.current=entries[0]?.isIntersecting??true})
    observer.observe(el)
    beatRef.current=Date.now()
    const timer=setInterval(()=>{
      if(document.hidden||!visibleRef.current||!readyRef.current)return
      if(Date.now()-beatRef.current>7000)setDead(true)
    },2000)
    return ()=>{observer.disconnect();clearInterval(timer)}
  },[dead,contentKey,generation])

  const reload=()=>{setDead(false);setErrors([]);setBlocked(null);readyRef.current=false;setGeneration(value=>value+1)}
  const title=props.title||prepared.title
  return <section ref={host} className={'qj-sandbox-card'+(fill?' is-fill':'')+(fullscreen?' is-fullscreen':'')+(props.className?' '+props.className:'')}
    aria-label={title||'互动卡片'}>
    <div className="qj-sandbox-bar">
      <span className="qj-sandbox-title">{title||'互动卡片'}</span>
      <span className="qj-sandbox-actions">
        <button type="button" className="qj-icon" aria-label="重新加载卡片" title="重新加载" onClick={reload}><IconRefresh size={15}/></button>
        {fullscreen
          ?<button type="button" className="qj-icon" aria-label="关闭全屏" title="关闭全屏" onClick={()=>setFullscreen(false)}><IconClose size={15}/></button>
          :<button type="button" className="qj-icon" aria-label="全屏展开卡片" title="全屏展开" onClick={()=>setFullscreen(true)}><IconExpand size={15}/></button>}
      </span>
    </div>
    {errors.map((message,index)=><div key={index} role="alert" className="qj-sandbox-error">
      <span>卡片出错：{message}</span>
      <button type="button" onClick={reload}>重新加载</button>
    </div>)}
    {blocked&&<div role="status" className="qj-sandbox-blocked">
      <span>{blocked}</span>
      <button type="button" className="qj-icon" aria-label="关闭提示" onClick={()=>setBlocked(null)}><IconClose size={13}/></button>
    </div>}
    {paused
      ?<div role="alert" className="qj-sandbox-dead" style={{minHeight:120}}>
        <p>这张卡在上次运行时可能把页面卡死了，已先暂停。</p>
        <button type="button" onClick={()=>{loadSuspects().delete(armKey);setPaused(false)}}>运行这张卡</button>
      </div>
      :dead
      ?<div role="alert" className="qj-sandbox-dead" style={{minHeight:Math.min(height,240)}}>
        <p>这张卡无响应（可能陷入死循环），已暂停以免耗电。</p>
        <button type="button" onClick={reload}>重新加载</button>
      </div>
      :armedKey===armKey?<iframe key={generation} ref={frame} title={title||'互动卡片'} sandbox="allow-scripts"
        referrerPolicy="no-referrer" srcDoc={srcDoc}
        style={fill||fullscreen?undefined:{height}}/>:null}
    {capped&&!fullscreen&&!fill&&<button type="button" className="qj-sandbox-expand" onClick={()=>setFullscreen(true)}>
      内容较长，全屏展开查看
    </button>}
  </section>
}
