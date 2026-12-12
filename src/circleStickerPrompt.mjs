import {CHAT_STICKER_URLS} from './chatStickerMap.mjs'

const everyday=['思考','略——！','收到','大问号','开心冒花','鼓掌','我错哪了','我没有生气','想你','暖好被窝','飘爱心','小狗要抱抱','嘴子逼人']
const names=Object.keys(CHAT_STICKER_URLS).filter(name=>name.length>1)
export function circleStickerPrompt(text){
  const input=String(text||'').slice(0,4000)
  const requested=names.filter(name=>input.includes(name)).sort((a,b)=>b.length-a.length).slice(0,6)
  return '【群聊表情】栖间已内置按名字显示图片的表情包，不需要图床链接。合适时可发一张，用 ![思考](思考) 的格式，两处都用同一个原名。用户点名的有效表情优先，可用名字：'+[...new Set([...requested,...everyday])].join('、')+'。不要用纯文字代替对方明确要求的表情，不确定名字就不编。'
}
