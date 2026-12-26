// 本地 sandbox Chromium（hatch-chromium-sandbox）无网络、连不上 127.0.0.1，
// 且必须 pipe 启动。CI 的 google-chrome 两样都不需要，全部按路径判断。
export const isSandboxChrome=path=>String(path||'').includes('hatch-chromium')
export async function installSandboxProxy(page,executablePath){
  if(!isSandboxChrome(executablePath))return
  await page.setRequestInterception(true)
  page.on('request',async req=>{
    try{
      const url=req.url()
      if(!url.startsWith('http://127.0.0.1:')){await req.abort().catch(()=>{});return}
      const res=await fetch(url,{method:req.method(),headers:req.headers(),body:['GET','HEAD','OPTIONS'].includes(req.method())?undefined:req.postData()})
      const headers={};res.headers.forEach((v,k)=>{if(!['content-encoding','content-length','transfer-encoding'].includes(k))headers[k]=v})
      await req.respond({status:res.status,headers,body:Buffer.from(await res.arrayBuffer())}).catch(()=>{})
    }catch{await req.abort().catch(()=>{})}
  })
}

export async function sandboxAuthorFrame(outerElement){
  const container=await outerElement.contentFrame()
  const author=await container.waitForSelector('iframe[title="卡片内容"]')
  return author.contentFrame()
}
