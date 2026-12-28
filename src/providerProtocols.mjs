import { convertAnthropicStream, convertResponsesStream, toResponsesRequest, toAnthropicRequest, imageDataParts, sseEvents } from './server/subscriptionChat.mjs'
import { mappedChatResponse } from './subscriptionChatResponse.mjs'
import {STREAM_MAX_DELTA_CHARS} from './chatSendState.mjs'
import {applySpecExtras} from './modelSpecs.mjs'

// Responses 保持原始图像与工具调用，不支持的内容必须报错，不能悄悄丢弃。
export function buildResponsesRequest(body) {
  const request=toResponsesRequest(body)
  const max=Number(body.max_completion_tokens ?? body.max_tokens)
  if(Number.isFinite(max)&&max>0)request.max_output_tokens=Math.floor(max)
  if(Number.isFinite(body.temperature))request.temperature=body.temperature
  if(Number.isFinite(body.top_p))request.top_p=body.top_p
  return request
}
export function responsesUrl(base) {
  const url=new URL(String(base||''))
  if(!['http:','https:'].includes(url.protocol))throw new Error('供应商地址无效')
  url.pathname=url.pathname.replace(/\/+$/,'').replace(/\/chat\/completions$/i,'').replace(/\/responses$/i,'')+'/responses'
  return url.href
}
// 原生 Anthropic Messages：文本、图片和工具轮次均保持，不把内容降为纯文本。
export function buildAnthropicRequest(body) {
  return toAnthropicRequest(body,{cacheSystem:false,strictTools:true,stringContent:false})
}
export function anthropicUrl(base) {
  const url=new URL(String(base||''))
  if(!['http:','https:'].includes(url.protocol))throw new Error('供应商地址无效')
  url.pathname=url.pathname.replace(/\/+$/,'').replace(/\/chat\/completions$/i,'').replace(/\/messages$/i,'')+'/messages'
  return url.href
}
// Gemini generateContent：函数签名随本轮工具 ID 往返，避免思考模型丢失签名。
export function buildGeminiRequest(body) {
  const contents=[],system=[],toolNames=new Map()
  const append=(role,parts)=>{if(!parts.length)return;const last=contents[contents.length-1];if(last?.role===role)last.parts.push(...parts);else contents.push({role,parts})}
  // 只有开头连续 system 进 systemInstruction（稳定前缀）；动态尾部 system 原位保留。
  let leadingSystem=true
  for(const item of Array.isArray(body.messages)?body.messages:[]) {
    if(item?.role==='system'||item?.role==='developer'){if(typeof item.content!=='string')throw new Error('系统消息格式不受支持');if(item.content){if(leadingSystem)system.push({text:item.content});else append('user',[{text:item.content}])}continue}
    leadingSystem=false
    if(item?.role==='tool') {
      const name=toolNames.get(String(item.tool_call_id||''));if(!name)throw new Error('Gemini 工具结果缺少对应调用')
      let value;try{value=JSON.parse(item.content)}catch{value={result:String(item.content||'')}}
      if(!value||typeof value!=='object'||Array.isArray(value))value={result:value}
      append('user',[{functionResponse:{name,response:value}}]);continue
    }
    const role=item?.role==='assistant'?'model':'user',parts=[]
    const content=Array.isArray(item?.content)?item.content:typeof item?.content==='string'?[{type:'text',text:item.content}]:[]
    for(const part of content){
      if(part?.type==='text'||part?.type==='input_text'){if(part.text)parts.push({text:String(part.text)});continue}
      if(role==='user'&&part?.type==='image_url'){
        const url=typeof part.image_url==='string'?part.image_url:part.image_url?.url
        const image=imageDataParts(url)
        if(!image)throw new Error('Gemini 图片需要 PNG、JPEG、GIF 或 WEBP 原始数据')
        parts.push({inlineData:image});continue
      }
      throw new Error('Gemini 协议不支持这种消息内容')
    }
    for(const call of Array.isArray(item?.tool_calls)?item.tool_calls:[]){
      let args;try{args=JSON.parse(call.function?.arguments||'{}')}catch{throw new Error('工具调用参数无效')}
      const name=String(call.function?.name||''),id=String(call.id||'');toolNames.set(id,name)
      const signature=id.startsWith('gemini-')?id.split('~').slice(1).join('~'):''
      parts.push({functionCall:{name,args},...(signature?{thoughtSignature:signature}:{})})
    }
    append(role,parts)
  }
  const request={contents}
  if(system.length)request.systemInstruction={parts:system}
  const gen={};const max=Number(body.max_completion_tokens??body.max_tokens)
  if(Number.isFinite(max)&&max>0)gen.maxOutputTokens=Math.floor(max)
  if(Number.isFinite(body.temperature))gen.temperature=body.temperature
  if(Number.isFinite(body.top_p))gen.topP=body.top_p
  if(Object.keys(gen).length)request.generationConfig=gen
  const functions=(Array.isArray(body.tools)?body.tools:[]).map(x=>x?.function).filter(x=>x?.name).map(x=>({name:x.name,description:String(x.description||''),parametersJsonSchema:x.parameters||{type:'object',properties:{}}}))
  if(functions.length){
    request.tools=[{functionDeclarations:functions}]
    if(body.tool_choice==='required')request.toolConfig={functionCallingConfig:{mode:'ANY'}}
    else if(body.tool_choice==='none')request.toolConfig={functionCallingConfig:{mode:'NONE'}}
    else if(body.tool_choice?.function?.name)request.toolConfig={functionCallingConfig:{mode:'ANY',allowedFunctionNames:[body.tool_choice.function.name]}}
  }
  return request
}
export async function convertGeminiStream(stream,sink,{maxToolArgsChars}={}){
  const calls=[];let finish='stop';let toolArgsChars=0
  const toolArgsCap=Math.max(1,Number(maxToolArgsChars)||STREAM_MAX_DELTA_CHARS)
  for await(const {data} of sseEvents(stream)){
    if(data==='[DONE]')break
    let item;try{item=JSON.parse(data)}catch{continue}
    if(item.error)throw new Error(item.error.message||'Gemini 返回错误')
    if(item.promptFeedback?.blockReason)throw new Error('Gemini 拒绝了此请求：'+item.promptFeedback.blockReason)
    const usage=item.usageMetadata
    if(usage){const input=Number(usage.promptTokenCount)||0,total=Number(usage.totalTokenCount)||0;const output=total?Math.max(0,total-input):(Number(usage.candidatesTokenCount)||0)+(Number(usage.thoughtsTokenCount)||0);sink.setUsage({prompt_tokens:input,completion_tokens:output,total_tokens:total||input+output,cached_tokens:usage.cachedContentTokenCount})}
    const candidate=item.candidates?.[0]
    if(candidate?.finishReason&&['SAFETY','RECITATION','BLOCKLIST','PROHIBITED_CONTENT'].includes(candidate.finishReason))throw new Error('Gemini 拒绝了此请求：'+candidate.finishReason)
    for(const part of candidate?.content?.parts||[]){
      if(part.text){if(part.thought)sink.reasoning?.(part.text);else sink.text(part.text)}
      if(part.functionCall?.name){const sig=typeof part.thoughtSignature==='string'?part.thoughtSignature:'';const args=JSON.stringify(part.functionCall.args||{})
        // 整份参数逐个累积计数，越限明示报错不保留无界 calls。
        toolArgsChars+=sig.length+String(part.functionCall.name).length+args.length
        if(toolArgsChars>toolArgsCap)throw new Error('工具参数超过单轮上限（'+toolArgsCap+' 字），已停止接收；本轮工具调用未执行，可缩小任务后重试。')
        calls.push({id:'gemini-'+calls.length+'~'+sig,name:part.functionCall.name,args})}
    }
    // finishReason 是终止事件：先吃完本帧尾部文字/工具，再收尾，
    // 不能等上游 EOF——保活不关流时正文已完整却永远「输出中」。
    if(candidate?.finishReason){
      if(candidate.finishReason==='MAX_TOKENS'&&!calls.length)finish='length'
      break
    }
  }
  if(calls.length)finish='tool_calls';sink.setTools(calls,finish)
}
export function geminiUrl(base,model){
  const url=new URL(String(base||''));if(!['http:','https:'].includes(url.protocol))throw new Error('供应商地址无效')
  const id=String(model||'').replace(/^models\//,'');if(!/^[A-Za-z0-9._-]+$/.test(id))throw new Error('Gemini 模型 ID 无效')
  const path=url.pathname.replace(/\/+$/,'').replace(/\/models$/i,'');url.pathname=path+'/models/'+encodeURIComponent(id)+':streamGenerateContent';url.searchParams.set('alt','sse');return url.href
}
export function providerChatResponse({protocol,endpoint,apiKey,body,specExtras},init,fetchImpl) {
  if(!['responses','anthropic','gemini'].includes(protocol)) return Promise.resolve(Response.json({error:'供应商协议不受支持'},{status:400}))
  let url
  try{url=protocol==='responses'?responsesUrl(endpoint):protocol==='anthropic'?anthropicUrl(endpoint):geminiUrl(endpoint,body?.model)}catch(error){return Promise.resolve(Response.json({error:error.message},{status:400}))}
  const headers={...(protocol==='anthropic'?{'Content-Type':'application/json','x-api-key':apiKey,'anthropic-version':'2023-06-01',Accept:'text/event-stream'}:protocol==='gemini'?{'Content-Type':'application/json','x-goog-api-key':apiKey,Accept:'text/event-stream'}:{'Content-Type':'application/json',Authorization:'Bearer '+apiKey,Accept:'text/event-stream'}),...(specExtras?.headers||{})}
  const buildBase=protocol==='anthropic'?buildAnthropicRequest:protocol==='gemini'?buildGeminiRequest:buildResponsesRequest
  // 规格 Headers/Body/内置工具真进请求（补20），按协议翻译。
  const build=specExtras?(input)=>applySpecExtras(buildBase(input),specExtras,protocol):buildBase
  return mappedChatResponse({body},init,fetchImpl,{url,errorLabel:'供应商',headers,build,convert:protocol==='anthropic'?convertAnthropicStream:protocol==='gemini'?convertGeminiStream:convertResponsesStream})
}
