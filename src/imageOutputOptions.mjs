// Optional parameters: omit defaults so existing gateways see exactly their old request.
export const IMAGE_RATIOS=['','1:1','3:4','4:3','16:9','9:16']
export const IMAGE_QUALITIES=['','standard','high']
const SIZES={'1:1':'1024x1024','3:4':'1152x1536','4:3':'1536x1152','16:9':'1536x864','9:16':'864x1536'}

export function imageOutputOptions(model,ratio,quality){
  const id=String(model||'').toLowerCase()
  const dalle2=id==='dall-e-2',dalle3=id==='dall-e-3'
  const fixedGPT=/^gpt-image-1(?:$|[.-])/.test(id)
  let size=Object.hasOwn(SIZES,ratio)?SIZES[ratio]:undefined
  if(size&&(dalle2||dalle3||fixedGPT)&&ratio!=='1:1'){
    if(dalle2)size='1024x1024'
    else {
      const portrait=ratio==='3:4'||ratio==='9:16'
      size=dalle3?(portrait?'1024x1792':'1792x1024'):(portrait?'1024x1536':'1536x1024')
    }
  }
  const rendering=quality==='high'?(dalle3?'hd':dalle2?'standard':'high'):quality==='standard'?(dalle2||dalle3?'standard':'medium'):undefined
  return {...(size?{size}:{}),...(rendering?{quality:rendering}:{})}
}

// Guard the fixed-destination subscription relay independently of the WebView.
export function codexImageOutputOptions(input){
  const {size,quality}=input
  if(size!==undefined&&!Object.values(SIZES).includes(size))return null
  if(quality!==undefined&&!['medium','high'].includes(quality))return null
  return {...(size?{size}:{}),...(quality?{quality}:{})}
}
