import {useEffect,useRef,useState} from 'react'
import {arrangePhoneLayout,editPhoneLayout,importPhoneLayout,phoneLayoutJSON,phoneLayoutKey,PHONE_SIZES,type WidgetItem,type PhoneSize} from './phoneGrid.mjs'
import {defaultPhoneLayout,phoneWidgets} from './phoneWidgets/registry'
import {saveBackupFile,backupFilesAvailable} from './nativeSystem.mjs'
import {confirmDialog} from './uiDialog'
import {readWidgetContext} from './widgetContext.mjs'
import {ALBUM_UPDATED} from './albumStore.mjs'
import {DREAM_UPDATED} from './dreamRunner.mjs'
import {normalizeSandboxConfig,sampleWidget} from './sandboxWidget.mjs'
import './PhoneSpace.css'

export function PhoneDesktop({person,open}:{person:string;open:(tab:'river'|'dream'|'album')=>void}){
  const key=phoneLayoutKey(person)
  const [items,setItems]=useState(()=>{
    try{return importPhoneLayout(localStorage.getItem(key)||'',[],phoneWidgets)}catch{return defaultPhoneLayout}
  })
  const [editing,setEditing]=useState(false),[error,setError]=useState(''),[exported,setExported]=useState('')
  const file=useRef<HTMLInputElement>(null)
  const [data,setData]=useState<Awaited<ReturnType<typeof readWidgetContext>>|null>(null)
  const [drafts,setDrafts]=useState<Record<string,string>>({})
  useEffect(()=>{
    let version=0
    const refresh=()=>{const ticket=++version;void readWidgetContext(person).then(value=>{if(ticket===version)setData(value)}).catch(()=>{})}
    const listener=(event:Event)=>{if((event as CustomEvent).detail===person)refresh()}
    window.addEventListener(ALBUM_UPDATED,listener)
    window.addEventListener(DREAM_UPDATED,listener)
    refresh()
    return()=>{version++;window.removeEventListener(ALBUM_UPDATED,listener);window.removeEventListener(DREAM_UPDATED,listener)}
  },[person])
  function change(update:()=>WidgetItem[]){
    try{const next=update();localStorage.setItem(key,phoneLayoutJSON(next));setItems(next);setError('')}
    catch(e){setError(e instanceof Error?e.message:'桌面保存失败')}
  }
  function exportLayout(item?:WidgetItem){
    const json=phoneLayoutJSON(item?[item]:items,item?'widget':'desktop')
    setExported(json)
    const name=(item?'qijian-widget-':'qijian-desktop-')+crypto.randomUUID()+'.json'
    if(backupFilesAvailable()){
      const saved=saveBackupFile(name,json)
      if(saved?.ok){setError('');return}
      setError(saved?.error||'文件保存失败，可从下方复制 JSON')
      return
    }
    const url=URL.createObjectURL(new Blob([json],{type:'application/json'}))
    const link=document.createElement('a')
    link.href=url;link.download=name;link.click()
    window.setTimeout(()=>URL.revokeObjectURL(url),1000)
  }
  return <div className="phone-space">
    <div className="phone-tools"><button type="button" onClick={()=>{setEditing(!editing);setExported('')}}>{editing?'完成':'布置桌面'}</button>
      {editing&&<>
        <button type="button" onClick={()=>file.current?.click()}>导入 JSON</button>
        <button type="button" onClick={()=>exportLayout()}>导出桌面</button>
        <button type="button" onClick={async()=>{if(await confirmDialog({title:'恢复默认桌面',message:'重置当前助手的桌面布局？'}))change(()=>defaultPhoneLayout)}}>恢复默认</button>
        <input ref={file} type="file" accept=".json,application/json" hidden onChange={async e=>{
          const input=e.currentTarget,selected=input.files?.[0];input.value=''
          if(!selected)return
          try{
            if(selected.size>128000)throw Error('桌面文件过大')
            const raw=await selected.text()
            change(()=>{
              const config=JSON.parse(raw)
              if(config && typeof config.html==='string' && !Object.hasOwn(config,'kind'))return arrangePhoneLayout([...items,{id:crypto.randomUUID(),type:'custom',size:'2×2',x:0,y:0,hidden:false,state:{config:normalizeSandboxConfig(config)}}],phoneWidgets)
              const incoming=importPhoneLayout(raw,items,phoneWidgets)
              return config?.kind==='desktop' ? incoming.map(item=>item.type==='custom'?{...item,id:crypto.randomUUID()}:item) : incoming
            })
          }
          catch(err){setError(err instanceof Error?err.message:'无法读取桌面文件')}
        }}/>
      </>}
    </div>
    {error&&<p role="alert">{error}</p>}
    {exported&&<label>导出 JSON<textarea className="phone-json" readOnly value={exported} onFocus={e=>e.currentTarget.select()}/></label>}
    <div className="phone-grid">{items.filter(item=>!item.hidden).map(item=>{
      const [width,height]=PHONE_SIZES[item.size]
      return <div className="phone-slot" data-size={item.size} key={item.id} style={{gridColumn:`${item.x+1} / span ${width}`,gridRow:`${item.y+1} / span ${height}`}}><span className="theme-decoration-card" aria-hidden="true"/>
        {phoneWidgets[item.type].render?.({person,id:item.id,note:data?.dream||undefined,photo:data?.album,open,state:item.state,setState:state=>change(()=>editPhoneLayout(items,item.id,{state},phoneWidgets))}) ??
          <span className="phone-widget">{phoneWidgets[item.type].label}<small>预留</small></span>}
      </div>
    })}</div>
    {editing&&<div className="phone-editor">
      {Object.entries(phoneWidgets).filter(([type])=>type==='custom'||!items.some(item=>item.type===type)).map(([type,widget])=><button key={type} onClick={()=>change(()=>arrangePhoneLayout([...items,{id:crypto.randomUUID(),type,size:widget.sizes[0],x:0,y:0,hidden:false,state:{}}],phoneWidgets))}>添加{widget.label}</button>)}
      {items.map((item,index)=>{
        const widget=phoneWidgets[item.type]
        const patch=(value:Partial<WidgetItem>)=>change(()=>editPhoneLayout(items,item.id,value,phoneWidgets))
        return <fieldset key={item.id}><legend>{widget.label} {items.filter(row=>row.type===item.type).length>1?index+1:''}</legend>
          <label><input type="checkbox" checked={!item.hidden} onChange={e=>patch({hidden:!e.target.checked})}/>显示</label>
          <label>尺寸 <select value={item.size} onChange={e=>patch({size:e.target.value as PhoneSize})}>{widget.sizes.map(size=><option key={size}>{size}</option>)}</select></label>
          <label>列 <input type="number" min={1} max={4} value={item.x+1} onChange={e=>{if(e.target.value)patch({x:Number(e.target.value)-1})}}/></label>
          <label>行 <input type="number" min={1} max={120} value={item.y+1} onChange={e=>{if(e.target.value)patch({y:Number(e.target.value)-1})}}/></label>
          {item.type==='custom'&&<details><summary>编辑 HTML / CSS / JS</summary>
            <label>配置 JSON<textarea value={drafts[item.id]??JSON.stringify(item.state.config||sampleWidget,null,2)}
              onChange={event=>setDrafts(old=>({...old,[item.id]:event.target.value}))}/></label>
            <button type="button" onClick={()=>change(()=>editPhoneLayout(items,item.id,{state:{config:normalizeSandboxConfig(JSON.parse(drafts[item.id]||JSON.stringify(item.state.config||sampleWidget)))}},phoneWidgets))}>应用配置</button>
          </details>}
          <button type="button" onClick={()=>exportLayout(item)}>导出组件</button>
          <button type="button" onClick={()=>change(()=>items.filter(row=>row.id!==item.id))}>移除</button>
        </fieldset>
      })}
    </div>}
  </div>
}
