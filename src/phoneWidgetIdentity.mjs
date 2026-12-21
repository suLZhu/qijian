import {arrangePhoneLayout} from './phoneGrid.mjs'
import {hasMeaningfulWidgetHtml} from './phoneWidgets/gomoku.mjs'

const ORIGINAL_BUILTINS=['builtin:memory','builtin:dream','builtin:album']
// 216 情绪看板退役：builtin:mood 不再进启动器；旧排序里残留的该 id
// 不在 available 集合内，会被 phoneLauncherIds 自然滤掉。
export const PHONE_LAUNCHER_BUILTINS=Object.freeze([...ORIGINAL_BUILTINS])
const custom=items=>items.filter(row=>row.type==='custom')
const TITLE_MAX=40
const titleKey=value=>typeof value==='string'?value.trim().normalize('NFC'):''

export function phoneLauncherIds(items,order){
  // Append the new entry so stored custom-widget slot numbers stay unchanged.
  const ids=[...ORIGINAL_BUILTINS,...custom(items).filter(row=>!row.hidden).map(row=>row.id)]
  const available=new Set(ids)
  const ranked=[]
  for(const id of order||[]){
    if(available.delete(id))ranked.push(id)
  }
  return [...ranked,...available]
}

function optionalTitle(value){
  if(value===undefined)return
  if(typeof value!=='string'||!value.trim()||value.trim().length>TITLE_MAX)throw Error('组件名称需要 1–40 字（图标可选，不填自动生成）')
  return value.trim()
}

function widgetConfigPatch(config){
  if(config===undefined)return
  if(!config||typeof config!=='object'||Array.isArray(config))throw Error('微件配置无效')
  const value={}
  for(const key of ['html','css','js','realtime']){
    if(!Object.hasOwn(config,key)||config[key]===undefined)continue
    if(typeof config[key] !== (key==='realtime'?'boolean':'string')) throw Error('微件 '+key+' 格式无效')
    value[key]=config[key]
  }
  if(value.html!==undefined&&!value.html.trim())throw Error('缺少微件 HTML')
  // 新 patch 坏了直接拒绝，不能靠 normalize 的 broken 兜底覆盖旧内容。
  for(const [key,limit] of [['html',8000],['css',5000],['js',10000]])
    if(value[key]!==undefined&&value[key].length>limit)throw Error('微件 '+key+' 格式或长度无效')
  return Object.keys(value).length ? value : undefined
}

function matchWidget(items,order,{id,name,slot,title}){
  const widgets=custom(items)
  let target
  if(id!==undefined){
    if(typeof id!=='string'||!id)throw Error('组件编号无效')
    target=widgets.find(row=>row.id===id)
    if(!target)throw Error('当前助手没有此编号的互动图标')
  }
  if(slot!==undefined){
    if(!Number.isSafeInteger(slot)||slot<1)throw Error('桌面位置需为从 1 开始的编号')
    const slotId=phoneLauncherIds(items,order)[slot-1]
    const row=widgets.find(widget=>widget.id===slotId)
    if(!row)throw Error('这个桌面位置没有可更新的互动图标')
    if(target&&target.id!==row.id)throw Error('组件编号和桌面位置指向不同图标')
    target=row
  }
  // With a persistent ID or visible launcher slot, title names the replacement.
  // Without one, title is only an exact selector. name can disambiguate a rename.
  const exact=name??(!target?title:undefined)
  if(exact!==undefined){
    if(target){
      if(titleKey(target.state.title)!==titleKey(exact))throw Error('指定名称和图标不一致')
    }else{
      const matches=widgets.filter(row=>titleKey(row.state.title)===titleKey(exact))
      if(matches.length!==1)throw Error(matches.length?'找到多个同名图标，请指定编号或桌面位置':'找不到同名图标；新建时请明确指定新建')
      target=matches[0]
    }
  }
  if(!target)throw Error('更新图标需要编号、原名称或桌面位置')
  return target
}

/** Updates have exactly one target and never fall back to creation. */
export function changePhoneWidget(items,order,request,config,game,registry,makeId=()=>crypto.randomUUID()){
  if(!request||typeof request!=='object'||Array.isArray(request))throw Error('互动图标参数无效')
  const {operation,slot}=request
  // 224：模型常把定位参数填空占位（id/name 空串、slot 默认 1）；
  // 空值视为未指定，create 时 slot 定位无意义直接忽略，不再误报。
  const id=typeof request.id==='string'&&request.id.trim()?request.id:undefined
  const title=optionalTitle(request.title)
  const name=typeof request.name==='string'&&!request.name.trim()?undefined:optionalTitle(request.name)
  // 图标完全可选：可传 emoji/icon 自选，不填由桌面自动生成占位（219）。
  const emojiRaw=request.emoji??request.icon
  if(emojiRaw!==undefined&&(typeof emojiRaw!=='string'||emojiRaw.trim().length>8))throw Error('emoji 需为 8 字以内的字符串，也可以不填')
  const emoji=typeof emojiRaw==='string'?emojiRaw.trim():undefined
  const patch=widgetConfigPatch(config)
  if(game!==undefined&&game!=='gomoku')throw Error('不支持的内置互动类型')
  if(operation==='create'){
    if(id!==undefined||name!==undefined)throw Error('新建时不可指定已有图标（id/name 是更新定位；新建不用填，slot 会被忽略）')
    if(!title)throw Error('新建组件需要名称 title；图标可选，不填自动生成，也可传 emoji 自选')
    if(!game&&!patch?.html)throw Error('新建组件需要内容：html（自定义）或 game=gomoku（内置五子棋）；图标可选，不填自动生成')
    // 内容优先于 game 参数：模型误带 game=gomoku 又给了账本 HTML 时，
    // 按自定义组件建，HTML 不许被丢弃（先棋后账本串台根因）。
    const effectiveGame=hasMeaningfulWidgetHtml(patch?.html)?undefined:game
    if(custom(items).some(row=>!row.hidden&&titleKey(row.state.title)===titleKey(title)))throw Error('已有同名图标，请更新原图标或为新图标换个名称')
    const newId=makeId()
    const next=arrangePhoneLayout([...items,{id:newId,type:'custom',size:'2×2',x:0,y:0,hidden:false,
      state:{title,...(emoji?{emoji}:{}),...(effectiveGame?{game:effectiveGame}:{config:patch})}}],registry)
    return {id:newId,items:next}
  }
  if(operation!==undefined&&operation!=='update')throw Error('请选择新建或更新')
  // Legacy calls must prove they are targeting a named existing item; no ambient create.
  if(operation===undefined&&(id!==undefined||slot!==undefined||name!==undefined))throw Error('通过编号、原名或位置更新时请明确指定更新')
  const row=matchWidget(items,order,{id,name,slot,title})
  if(title!==undefined&&titleKey(row.state.title)!==titleKey(title)&&
    custom(items).some(other=>other.id!==row.id&&!other.hidden&&titleKey(other.state.title)===titleKey(title)))throw Error('已有同名图标，请换个名称')
  const currentGame=row.state.game==='gomoku'?'gomoku':undefined
  // 明确给了真内容 HTML 就是要这个组件显示这份内容：存量串台组件
  // （带 game 标记的账本）由此恢复成自定义，ID 与本地存档保留。
  const contentWins=hasMeaningfulWidgetHtml(patch?.html)
  if(game&&game!==currentGame&&!contentWins)throw Error('更新不可更换内置互动类型，请另行新建')
  if(currentGame&&patch&&!contentWins)throw Error('内置棋盘不接受网页代码')
  const baseConfig=row.state.config&&typeof row.state.config==='object'&&!Array.isArray(row.state.config)?row.state.config:{}
  const state={...row.state,...(title!==undefined?{title}:{}),...(emoji!==undefined?{emoji}:{}),...(patch?{config:{...baseConfig,...patch}}:{})}
  if(contentWins){delete state.game;delete state.broken}
  const normalized=registry.custom.normalizeState?.(state)??state
  if(!contentWins&&(normalized.game==='gomoku'?'gomoku':undefined)!==currentGame)throw Error('更新不可更换内置互动类型，请另行新建')
  // Changing content must not pass through layout reflow, nor replace other row objects.
  const merged={...row.state,...normalized}
  if(contentWins){delete merged.game;delete merged.broken}
  const next=items.map(item=>item===row?{...row,state:merged}:item)
  return {id:row.id,items:next}
}
