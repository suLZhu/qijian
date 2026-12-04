import {Capacitor,registerPlugin} from '@capacitor/core'

const native=registerPlugin('QijianChatLocation')
const android=()=>Capacitor.getPlatform()==='android'
export const canReadLocationAddress=()=>android()&&Capacitor.isPluginAvailable('QijianChatLocation')
export const MAX_LABEL_ACCURACY=180

export function cleanLocationText(value,limit){
  return typeof value==='string'?value.replace(/[\s\p{Cc}\p{Cf}]+/gu,' ').trim().slice(0,limit):''
}

export function normalizeLocationPoint(value){
  if(!value||typeof value!=='object')return null
  const {latitude,longitude,accuracy}=value
  if(![latitude,longitude,accuracy].every(n=>typeof n==='number'&&Number.isFinite(n))||
    Math.abs(latitude)>90||Math.abs(longitude)>180||accuracy<0)return null
  return {latitude,longitude,accuracy}
}

export function normalizeLocationPlaces(value){
  if(!Array.isArray(value))return []
  const seen=new Set()
  return value.slice(0,16).flatMap(entry=>{
    const point=normalizeLocationPoint(entry),label=cleanLocationText(entry?.label,48)
    if(!point||point.accuracy>MAX_LABEL_ACCURACY||!label||seen.has(label))return []
    seen.add(label)
    return [{...point,label,address:cleanLocationText(entry.address,160)}]
  })
}

function distance(a,b){
  const toRadians=Math.PI/180
  const angle=(b.latitude-a.latitude)*toRadians
  const meridian=(b.longitude-a.longitude)*toRadians
  const x=Math.sin(angle/2)**2+Math.cos(a.latitude*toRadians)*Math.cos(b.latitude*toRadians)*Math.sin(meridian/2)**2
  return 12742000*Math.asin(Math.min(1,Math.sqrt(x)))
}

// Coarse fixes and competing nearby locations need a user's explicit choice.
export function matchingLocationPlace(value,places){
  const point=normalizeLocationPoint(value)
  if(!point||point.accuracy>MAX_LABEL_ACCURACY)return null
  const candidates=normalizeLocationPlaces(places).map(place=>({place,meters:distance(point,place)}))
    .filter(({place,meters})=>meters<=Math.min(250,Math.max(65,point.accuracy+place.accuracy)))
    .sort((a,b)=>a.meters-b.meters)
  return candidates.length===1||
    (candidates.length>1&&candidates[1].meters-candidates[0].meters>Math.max(45,point.accuracy))
    ?candidates[0].place:null
}

export async function readCurrentLocation(){
  let value
  if(android()){
    if(!canReadLocationAddress())throw Error('这个安卓包还不支持定位，请更新后再试。')
    value=await native.locate()
  }else{
    if(!globalThis.navigator?.geolocation||!globalThis.isSecureContext)throw Error('这个页面无法定位，请用 HTTPS 打开或手填地址。')
    value=await new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(
      result=>resolve(result.coords),
      error=>reject(Error(error.code===1?'没有定位权限，可在系统或浏览器设置中开启。':error.code===3?'定位超时，请重试。':'无法定位，请检查设备定位服务。')),
      {enableHighAccuracy:true,maximumAge:0,timeout:12000},
    ))
  }
  const point=normalizeLocationPoint(value)
  if(!point)throw Error('没有取得有效位置，请重试。')
  return point
}

export async function readCurrentLocationAddress(point){
  if(!canReadLocationAddress())return ''
  const fix=normalizeLocationPoint(point)
  if(!fix)throw Error('请先重新读取当前位置。')
  return cleanLocationText((await native.address(fix))?.address,160)
}
