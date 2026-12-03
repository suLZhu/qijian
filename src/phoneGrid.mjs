import { memoryScope } from './memorySchema.mjs'

export const PHONE_SIZES = Object.freeze({'1×1':[1,1],'2×1':[2,1],'2×2':[2,2],'4×2':[4,2],'4×4':[4,4]})
const ROWS=120
const MAX_SERIALIZED_LENGTH=128000
export const phoneLayoutKey=(assistantId,partition)=>'ai-home.phoneLayout.'+encodeURIComponent(JSON.stringify(memoryScope(assistantId,partition)))

export function arrangePhoneLayout(items,registry) {
  if(!Array.isArray(items)||items.length>48)throw Error('最多可布置 48 个组件')
  const occupied=new Set(), ids=new Set()
  return items.map(source=>{
    const item=source && (source.type==='album'||source.type==='custom') && source.size==='1×1' && registry[source.type]?.sizes.includes('2×2')
      ? {...source,size:'2×2',x:Math.min(2,source.x),y:Math.min(118,source.y)} : source
    if (!item || typeof item.id!=='string' || !/^[\w-]{1,80}$/.test(item.id) || ids.has(item.id) || !Object.hasOwn(registry,item.type) || !registry[item.type].sizes.includes(item.size)) throw Error('组件、尺寸或编号无效')
    ids.add(item.id)
    const [width,height]=PHONE_SIZES[item.size]
    const allowed=(x,y)=>Number.isInteger(x)&&Number.isInteger(y)&&x>=0&&x+width<=4&&y>=0&&y+height<=ROWS
    if (!allowed(item.x,item.y)) throw Error('组件坐标超出画布')
    const cells=(x,y)=>Array.from({length:width*height},(_,i)=>(y+Math.floor(i/width))*4+x+i%width)
    let {x,y}=item
    const hidden=item.hidden===true
    if (!hidden) {
      if (cells(x,y).some(cell=>occupied.has(cell))) {
        let found=false
        for(let n=0;n<ROWS*4;n++){
          const col=n%4,row=Math.floor(n/4)
          if(allowed(col,row)&&!cells(col,row).some(cell=>occupied.has(cell))){x=col;y=row;found=true;break}
        }
        if(!found)throw Error('桌面已满')
      }
      cells(x,y).forEach(cell=>occupied.add(cell))
    }
    const state=registry[item.type].normalizeState?.(item.state) ?? {}
    return {id:item.id,type:item.type,size:item.size,x,y,hidden,state}
  })
}

export function editPhoneLayout(items,id,patch,registry) {
  const index=items.findIndex(item=>item.id===id)
  if(index<0)throw Error('组件不存在')
  const item={...items[index],...patch}
  if(!Object.hasOwn(PHONE_SIZES,item.size))throw Error('组件尺寸无效')
  const [w,h]=PHONE_SIZES[item.size]
  item.x=Math.min(4-w,item.x)
  item.y=Math.min(ROWS-h,item.y)
  const placed=arrangePhoneLayout([item,...items.filter(old=>old.id!==id)],registry)
  const byId=new Map(placed.map(row=>[row.id,row]))
  return items.map(row=>byId.get(row.id))
}

export function phoneLayoutJSON(items,kind='desktop') {
  return JSON.stringify({schemaVersion:1,kind,items},null,2)
}

export function serializePhoneLayoutForStorage(items) {
  const raw=phoneLayoutJSON(items)
  if(raw.length>MAX_SERIALIZED_LENGTH)throw Error('桌面内容过大，无法保存')
  return raw
}

export function importPhoneLayout(raw,existing,registry,makeId=()=>crypto.randomUUID()) {
  if(typeof raw!=='string'||raw.length>MAX_SERIALIZED_LENGTH)throw Error('桌面文件过大')
  const data=JSON.parse(raw)
  if(data?.schemaVersion!==1||!Array.isArray(data.items)||data.items.length>48||!['desktop','widget'].includes(data.kind)||(data.kind==='widget'&&data.items.length!==1))throw Error('桌面文件格式无效')
  const items=arrangePhoneLayout(data.items,registry)
  return data.kind==='desktop'?items:arrangePhoneLayout([...existing,{...items[0],id:makeId()}],registry)
}
