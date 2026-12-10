import {upstreamErrorBody,readHttpErrorDetail} from './chatHttpError.mjs'
// 本机与服务器共用模型目录读取；订阅传入单独的代理 fetch，普通供应商传入直连 fetch。
export async function fetchProviderModels({target,apiKey,protocol='',fetchImpl,signal}) {
  const google=protocol==='gemini'
  const headers=protocol==='anthropic'?{'x-api-key':apiKey,'anthropic-version':'2023-06-01'}:google?{'x-goog-api-key':apiKey}:{Authorization:'Bearer '+apiKey}
  const found=new Set(),tokens=new Set();let next=''
  for(let page=0;page<50;page++) {
    const url=new URL(target)
    if(next)url.searchParams.set(google?'pageToken':'after_id',next)
    const upstream=await fetchImpl(url.href,{headers,redirect:'error',signal})
    if(!upstream.ok){
      const problem=upstreamErrorBody(upstream.status,await readHttpErrorDetail(upstream),{label:'模型目录',secrets:[apiKey]})
      throw Object.assign(new Error(problem.error),{status:upstream.status,problem})
    }
    const text=await upstream.text()
    let data;try{data=JSON.parse(text)}catch{throw new Error('上游返回的不是合法 JSON')}
    const items=google?(Array.isArray(data?.models)?data.models:[]):(Array.isArray(data?.data)?data.data:[])
    for(const item of items){const value=google?item?.name:item?.id;if(typeof value==='string'&&value.trim())found.add(google?value.trim().replace(/^models\//,''):value.trim())}
    if(protocol==='anthropic' && data?.has_more && !data?.last_id)throw new Error('模型目录分页异常，未保存不完整结果')
    next=google?String(data?.nextPageToken||''):protocol==='anthropic'&&data?.has_more?String(data.last_id):''
    if(!next)break
    if(tokens.has(next)||page===49)throw new Error('模型目录分页异常，未保存不完整结果')
    tokens.add(next)
  }
  if(!found.size)throw new Error('接口响应正常，但未返回可用模型列表')
  return [...found]
}
