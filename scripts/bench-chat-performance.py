# Synthetic benchmark only: uses isolated Chromium contexts and intercepts external network.
# Build app, serve dist, set QJ_BENCH_ORIGIN and QJ_CHROMIUM, then run with Python Playwright.
from playwright.sync_api import sync_playwright
import json,os,sys
origin=os.environ.get('QJ_BENCH_ORIGIN','http://127.0.0.1:5198')
chromium=os.environ.get('QJ_CHROMIUM','/tmp/chromium')
seed="""async ({n,v3})=>{
const people=['assistant-yanweixi','assistant-yanshuo'], conversations={}, activeConversationIds={}
const at='2026-12-25T06:00:00.000Z'
for(const [k,p] of people.entries()){
  conversations[p]=Array.from({length:4},(_,w)=>({id:p+'-'+w,title:'测试会话 '+w,updatedAt:at,messages:Array.from({length:n/8},(_,i)=>({id:p+'-'+w+'-'+i,role:i%2?'assistant':'user',at,content:(i===0?'测试约定数字48291。':'第'+i+'条聊天，')+'日常文字，'.repeat(80)}))}))
  activeConversationIds[p]=p+'-0'
}
const db=await new Promise((r,j)=>{const q=indexedDB.open('qijian-local-chats',1);q.onupgradeneeded=()=>q.result.createObjectStore('snapshots');q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)})
const t=db.transaction('snapshots','readwrite'),s=t.objectStore('snapshots')
for(const [i,k] of ['previous','current'].entries()){
 if(!v3){s.put({version:2,generation:i+1,conversations,activeConversationIds},k);continue}
 const streams=[]
 for(const [owner,list] of Object.entries(conversations))for(const conv of list){
  const {messages,...meta}=conv,id=JSON.stringify([conv.id,0]),refs=[]
  for(let start=0,j=0;start<messages.length;start+=64,j++){
   const key='chat-chunk:'+k+':'+JSON.stringify([owner,id,j]),rev=owner+conv.id+j,chunk=messages.slice(start,start+64)
   refs.push({key,rev,count:chunk.length});s.put({rev,messages:chunk},key)
  }
  streams.push({owner,id,meta,length:messages.length,refs})
 }
 s.put({format:'qijian-chat-chunks-v3',version:3,generation:i+1,owners:people,activeConversationIds,streams},k)
}
await new Promise((r,j)=>{t.oncomplete=r;t.onabort=j});db.close()
const vendor={id:'fake-vendor',name:'测试',endpoint:location.origin+'/mock/v1',apiProtocol:'openai',keys:[{id:'key',value:'fictional'}],models:[{id:'model-a',selected:true}]}
for(const [k,v] of Object.entries({assistants:people.map((id,i)=>({id,name:['小晏','言朔'][i]})),vendors:[vendor],modelProfiles:[{id:'profile-a',name:'测试模型',vendorId:vendor.id,endpoint:vendor.endpoint,model:'model-a'}],defaultModel:'profile-a',bindings:Object.fromEntries(people.map(p=>[p,{modelProfileId:'profile-a'}])),activeConversationIds,chatDisplay:{toolsEnabled:false,timeEnabled:false,historyMode:'lean'}}))localStorage.setItem('ai-home.'+k,JSON.stringify(v))
localStorage.setItem('ai-home.chatStorage.v1','indexed')
return {rows:n,chars:JSON.stringify(conversations).length,v3}
}"""
instrument="""()=>{
 window.metrics={long:[],idb:[],frames:[],model:[],marks:[],chunks:0,workerErrors:[]}
 new PerformanceObserver(l=>{for(const x of l.getEntries())metrics.long.push([Math.round(x.startTime),Math.round(x.duration)])}).observe({type:'longtask',buffered:true})
 for(const key of ['get','put']){const orig=IDBObjectStore.prototype[key];IDBObjectStore.prototype[key]=function(...args){const start=performance.now();const r=orig.apply(this,args);const sync=performance.now()-start;const db=this.transaction.db.name;const slot=String(args[key==='get'?0:1]);if(db==='qijian-local-chats'&&key==='put'&&slot.startsWith('chat-chunk:'))metrics.chunks++;r.addEventListener('success',()=>{if(db==='qijian-local-chats'&&!slot.startsWith('chat-chunk:'))metrics.idb.push({key,slot,start:Math.round(start),sync:Math.round(sync),total:Math.round(performance.now()-start),chunks:metrics.chunks})});return r}}
 let last=performance.now();function frame(t){if(t-last>50)metrics.frames.push([Math.round(t),Math.round(t-last)]);last=t;requestAnimationFrame(frame)}requestAnimationFrame(frame)
 const original=window.fetch;window.fetch=async function(input,init){if(String(input).includes('/mock/v1/chat/completions')){const body=JSON.parse(init.body);metrics.model.push({at:Math.round(performance.now()),stream:body.stream,hasNumber:body.messages.some(row=>String(row.content).includes('48291'))});if(!body.stream)return Response.json({choices:[{message:{content:'{}'}}]});let i=0;const stream=new ReadableStream({start(c){const timer=setInterval(()=>{if(i++<12)c.enqueue(new TextEncoder().encode('data: '+JSON.stringify({choices:[{delta:{content:'这是一段测试回复。'}}]})+'\\n\\n'));else{clearInterval(timer);c.enqueue(new TextEncoder().encode('data: [DONE]\\n\\n'));c.close()}},80)}});return new Response(stream,{headers:{'content-type':'text/event-stream'}})}return original.apply(this,arguments)}
}"""
failures=[]
with sync_playwright() as p:
 for n,v3 in [(24000,False),(100000,True)]:
  b=p.chromium.launch(executable_path=chromium,headless=True,args=['--no-sandbox','--disable-dev-shm-usage','--no-zygote','--single-process'])
  page=b.new_page(viewport={'width':390,'height':844})
  page.route('**/seed',lambda r:r.fulfill(body='<html>seed</html>',content_type='text/html'))
  page.route('**/*',lambda r:r.continue_() if r.request.url.startswith(origin) else r.abort())
  page.goto(origin+'/seed')
  print('SEED',page.evaluate(seed,{'n':n,'v3':v3}),flush=True)
  page.add_init_script('('+instrument+')()')
  cdp=page.context.new_cdp_session(page);cdp.send('Emulation.setCPUThrottlingRate',{'rate':4})
  page.on('pageerror',lambda e: print('ERR',str(e)[:400],flush=True))
  page.on('console',lambda e: print('CONSOLE',e.text[:200],flush=True) if e.type=='error' else None)
  page.goto(origin+'/',wait_until='domcontentloaded')
  try:
   home=page.locator('.qj-home-chat-entry').first
   home.wait_for(timeout=150000)
   print('HOME',round(page.evaluate('performance.now()')),flush=True)
   page.wait_for_timeout(2000)
   page.evaluate("metrics.marks.push(['enter',Math.round(performance.now())])")
   home.click(timeout=20000)
   field=page.locator('.qj-compose-input').first;field.wait_for(timeout=20000)
   page.evaluate("metrics.marks.push(['chat',Math.round(performance.now()),document.querySelectorAll('.qj-message').length])")
   for i,text in enumerate(['你好，今天开心。','再说一句，今天开心。','还记得测试约定数字48291吗？']):
    field.fill(text)
    page.locator('[aria-label="发送"]:not(:disabled)').first.click(timeout=30000)
    page.evaluate("(i)=>metrics.marks.push(['send'+i,Math.round(performance.now())])",i)
    page.wait_for_function('(i)=>metrics.model.filter(x=>x.stream).length>i',arg=i,timeout=60000)
    print('SEND',i,page.evaluate('({marks:metrics.marks,model:metrics.model,chunks:metrics.chunks})'),flush=True)
    page.wait_for_timeout(5000)
   assert page.evaluate('metrics.model.filter(x=>x.stream).at(-1).hasNumber'), '明确数字未进入模型请求'
   page.evaluate("metrics.marks.push(['search',Math.round(performance.now())])")
   page.get_by_role('button',name='搜历史',exact=True).click()
   q=page.get_by_role('textbox',name='搜索关键词')
   q.fill('48291')
   page.get_by_role('status').filter(has_text='找到').first.wait_for(timeout=60000)
   page.evaluate("metrics.marks.push(['search-done',Math.round(performance.now())])")
   print('SEARCH',page.get_by_role('status').filter(has_text='找到').first.inner_text(),flush=True)
   # click oldest result in current window if available; must not render thousands.
   page.locator('.qj-chat-search li button').first.click()
   page.wait_for_timeout(1800)
   page.evaluate("metrics.marks.push(['jump',Math.round(performance.now()),document.querySelectorAll('.qj-message').length])")
   assert page.locator('.qj-message').count()<=120,'来源定位渲染了过多历史'
   page.evaluate("metrics.marks.push(['switch',Math.round(performance.now())])")
   page.locator('[aria-label="切换助手"]').first.click(timeout=20000)
   page.wait_for_timeout(1500)
   page.evaluate("metrics.marks.push(['switched',Math.round(performance.now()),document.querySelectorAll('.qj-message').length])")
   print('RESULT',json.dumps(page.evaluate("({metrics,boot:window.__qjBoot,body:document.body.innerText.slice(-220)})"),ensure_ascii=False),flush=True)
  except Exception as e:
   failures.append(str(e))
   print('FAIL',str(e),page.evaluate("({metrics,boot:window.__qjBoot,body:document.body.innerText.slice(0,320)})"),flush=True)
  b.close()

if failures:raise SystemExit('Benchmark failed: '+str(failures))
