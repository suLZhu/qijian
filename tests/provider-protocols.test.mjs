import test from 'node:test'
import assert from 'node:assert/strict'
import {buildResponsesRequest,responsesUrl,providerChatResponse} from '../src/providerProtocols.mjs'
import {runRouteChat} from '../src/chatRouteRunner.mjs'
import {routeRequestParams} from '../src/modelRoutes.mjs'

test('Responses 请求保留图像、工具调用与参数',()=>{
 const request=buildResponsesRequest({model:'gpt',messages:[{role:'system',content:'规则'},{role:'user',content:[{type:'text',text:'看看'},{type:'image_url',image_url:{url:'data:image/png;base64,AAAA',detail:'high'}}]},{role:'assistant',content:null,tool_calls:[{id:'call-1',function:{name:'weather',arguments:'{"city":"东京"}'}}]},{role:'tool',tool_call_id:'call-1',content:'晴'}],max_tokens:100,temperature:0.2})
 assert.equal(request.instructions,'规则');assert.deepEqual(request.input[0].content[1],{type:'input_image',image_url:'data:image/png;base64,AAAA',detail:'high'})
 assert.equal(request.input[1].call_id,'call-1');assert.equal(request.input[2].output,'晴');assert.equal(request.max_output_tokens,100);assert.equal(request.temperature,0.2)
 assert.throws(()=>buildResponsesRequest({messages:[{role:'user',content:[{type:'input_audio',input_audio:{}}]}]}),/不支持/)
 assert.equal(responsesUrl('https://example.org/v1/chat/completions'),'https://example.org/v1/responses')
})
test('Responses 使用直连传输并转换真实流式文本和用量',async()=>{
 let captured
 const fake=async(url,init)=>{captured={url,init,body:JSON.parse(init.body)};return new Response('data: '+JSON.stringify({type:'response.output_text.delta',delta:'你好'})+'\n\ndata: '+JSON.stringify({type:'response.completed',response:{usage:{input_tokens:4,output_tokens:2,total_tokens:6}}})+'\n\n',{status:200,headers:{'Content-Type':'text/event-stream'}})}
 const r=await providerChatResponse({protocol:'responses',endpoint:'https://example.org/v1',apiKey:'test',body:{model:'x',messages:[{role:'user',content:'你好'}],stream:true}},{},fake)
 const text=await r.text();assert.equal(captured.url,'https://example.org/v1/responses');assert.equal(captured.init.headers.Authorization,'Bearer test');assert.match(text,/你好/);assert.match(text,/"prompt_tokens":4/);assert.match(text,/\[DONE\]/)
})
test('Responses 线路与普通 API 一样直连，订阅线路保持原有协议',async()=>{
 const vendor={id:'v1',responseApi:true,keys:[{id:'k',value:'test'}]}
 const route=routeRequestParams({id:'r',label:'线路',vendorId:'v1',baseUrl:'https://example.org/v1',model:'x'},[vendor],[],[])
 assert.equal(route.providerProtocol,'responses')
 let used=0
 const response=await runRouteChat({routes:[route],body:{model:'x',messages:[{role:'user',content:'a'}]},timeEnabled:false,fetchImpl:async()=>{used++;return new Response('data: '+JSON.stringify({type:'response.output_text.delta',delta:'好'})+'\n\n',{status:200})},subscriptionFetchImpl:()=>{throw Error('不应走订阅代理')}})
 assert.equal(response.ok,true);assert.equal(used,1);assert.match(await response.upstream.text(),/好/)
})

test('Claude 原生协议保留图片、工具轮次与真实返回',async()=>{
 const {buildAnthropicRequest,anthropicUrl}=await import('../src/providerProtocols.mjs')
 const body={model:'claude-test',messages:[{role:'system',content:'规则'},{role:'user',content:[{type:'text',text:'看图'},{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}}]},{role:'assistant',tool_calls:[{id:'call-x',function:{name:'time',arguments:'{"x":1}'}}]},{role:'tool',tool_call_id:'call-x',content:'结果'}],tools:[{type:'function',function:{name:'time',description:'时间',parameters:{type:'object',properties:{}}}}],max_tokens:50,stream:true}
 const request=buildAnthropicRequest(body);assert.equal(request.messages[0].content[1].source.media_type,'image/png');assert.equal(request.messages[1].content[0].input.x,1);assert.equal(request.messages[2].content[0].tool_use_id,'call-x');assert.equal(request.tools[0].name,'time');assert.equal(anthropicUrl('https://api.example/v1'),'https://api.example/v1/messages')
 let requestSeen
 const response=await providerChatResponse({protocol:'anthropic',endpoint:'https://api.example/v1',apiKey:'test-key',body},{},async(url,init)=>{requestSeen={url,headers:init.headers};return new Response('event: message_start\ndata: '+JSON.stringify({type:'message_start',message:{usage:{input_tokens:5}}})+'\n\nevent: content_block_delta\ndata: '+JSON.stringify({type:'content_block_delta',delta:{type:'text_delta',text:'你好'}})+'\n\nevent: message_delta\ndata: '+JSON.stringify({type:'message_delta',usage:{output_tokens:2}})+'\n\nevent: message_stop\ndata: '+JSON.stringify({type:'message_stop'})+'\n\n',{status:200})})
 assert.equal(requestSeen.url,'https://api.example/v1/messages');assert.equal(requestSeen.headers['x-api-key'],'test-key');assert.equal(requestSeen.headers['anthropic-version'],'2023-06-01');assert.match(await response.text(),/你好/)
})

test('Gemini 原生协议保留图片、函数参数、思考签名与用量',async()=>{
 const {buildGeminiRequest,geminiUrl}=await import('../src/providerProtocols.mjs')
 const {fetchProviderModels}=await import('../src/providerModels.mjs')
 let page=0
 const models=await fetchProviderModels({target:'https://example.org/v1beta/models',apiKey:'test-key',protocol:'gemini',fetchImpl:async(url,init)=>{assert.equal(init.headers['x-goog-api-key'],'test-key');page++;if(page===1)return Response.json({models:[{name:'models/gemini-a'}],nextPageToken:'next'});assert.match(url,/pageToken=next/);return Response.json({models:[{name:'models/gemini-b'}]})}})
 assert.deepEqual(models,['gemini-a','gemini-b'])
 const body={model:'gemini-a',stream:true,messages:[{role:'system',content:'规则'},{role:'user',content:[{type:'text',text:'看图'},{type:'image_url',image_url:{url:'data:image/png;base64,AAAA'}}]}],tools:[{type:'function',function:{name:'time',parameters:{type:'object',properties:{}}}}],tool_choice:'required'}
 const req=buildGeminiRequest(body);assert.equal(req.contents[0].parts[1].inlineData.mimeType,'image/png');assert.equal(req.toolConfig.functionCallingConfig.mode,'ANY');assert.equal(req.tools[0].functionDeclarations[0].name,'time')
 assert.equal(geminiUrl('https://example.org/v1beta','gemini-a'),'https://example.org/v1beta/models/gemini-a:streamGenerateContent?alt=sse')
 const events=[{candidates:[{content:{parts:[{text:'思考',thought:true},{functionCall:{name:'time',args:{city:'东京'}},thoughtSignature:'abc+/='}]}}]},{usageMetadata:{promptTokenCount:5,candidatesTokenCount:2,totalTokenCount:7}}]
 let seen
 const res=await providerChatResponse({protocol:'gemini',endpoint:'https://example.org/v1beta',apiKey:'test',body},{},async(url,init)=>{seen={url,headers:init.headers};return new Response(events.map(x=>'data: '+JSON.stringify(x)+'\n\n').join(''),{status:200})})
 const text=await res.text();assert.match(text,/思考/);assert.match(text,/reasoning_content/);assert.match(text,/"prompt_tokens":5/);assert.equal(seen.headers['x-goog-api-key'],'test')
 const eventsOut=text.split('\n').filter(x=>x.startsWith('data: {')).map(x=>JSON.parse(x.slice(6)))
 const call=eventsOut.flatMap(x=>x.choices?.[0]?.delta?.tool_calls||[])[0]
 const follow=buildGeminiRequest({messages:[{role:'user',content:'时间'},{role:'assistant',content:null,tool_calls:[call]},{role:'tool',tool_call_id:call.id,content:'{"ok":true}'}]})
 assert.equal(follow.contents[1].parts[0].thoughtSignature,'abc+/=');assert.equal(follow.contents[2].parts[0].functionResponse.name,'time');assert.equal(follow.contents[2].parts[0].functionResponse.response.ok,true)
})

test('流协议解析支持 CRLF 与拆分的 UTF-8 内容',async()=>{
 const {sseEvents}=await import('../src/server/subscriptionChat.mjs')
 const bytes=new TextEncoder().encode('event: message\r\ndata: {"text":"你好"}\r\n\r\ndata: [DONE]\r\n\r\n')
 async function* parts(){for(let i=0;i<bytes.length;i+=3)yield bytes.slice(i,i+3)}
 const events=[];for await(const event of sseEvents(parts()))events.push(event)
 assert.equal(events[0].event,'message');assert.equal(JSON.parse(events[0].data).text,'你好');assert.equal(events[1].data,'[DONE]')
})

test('Claude 模型目录分页完整读取并拒绝不完整游标',async()=>{
 const {fetchProviderModels}=await import('../src/providerModels.mjs')
 let n=0
 const items=await fetchProviderModels({target:'https://example.org/v1/models',apiKey:'k',protocol:'anthropic',fetchImpl:async(url)=>{n++;return n===1?Response.json({data:[{id:'a'}],has_more:true,last_id:'a'}):(assert.match(url,/after_id=a/),Response.json({data:[{id:'b'}],has_more:false}))}})
 assert.deepEqual(items,['a','b'])
 await assert.rejects(fetchProviderModels({target:'https://example.org/v1/models',apiKey:'k',protocol:'anthropic',fetchImpl:async()=>Response.json({data:[{id:'a'}],has_more:true})}),/分页异常/)
})
