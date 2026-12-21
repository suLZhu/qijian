import {pickerBootstrap,pickerStyle} from './widgetPicker.mjs'
export const sampleWidget=Object.freeze({
  html:'<p>便利贴</p><textarea data-input="note" aria-label="便签"></textarea><button data-action="save">保存</button><small data-output="status"></small>',
  css:'textarea{box-sizing:border-box;width:100%;resize:vertical;background:var(--field);color:var(--ink);border:1px solid var(--line)} p{margin:0 0 4px}',
  js:`qijian.get("note").then(value=>qijian.render("note",value||"")); qijian.onAction(async (action, fields)=>{if(action==="save"){await qijian.set("note",fields.note||""); qijian.render("status","已保存");}});`,
})
export function normalizeSandboxConfig(input){
  // config 缺失/损坏绝不拿便利贴样本冒充原组件：抛错由上层走 broken 恢复。
  if(!input || typeof input!=='object' || Array.isArray(input))throw Error('微件配置损坏或缺失')
  const out={}
  for(const [key,limit] of [['html',8000],['css',5000],['js',10000]]){
    if(input[key]!==undefined&&(typeof input[key]!=='string'||input[key].length>limit))throw Error('微件 '+key+' 格式或长度无效')
    out[key]=input[key] || ''
  }
  if(!out.html)throw Error('缺少微件 HTML')
  if(input.realtime===true)out.realtime=true
  return out
}
const HTML_TAGS=['div','span','p','strong','em','small','section','ul','li','button','input','textarea','label','select','option','output','br',
  'main','article','aside','header','footer','figure','figcaption','h1','h2','h3','h4','h5','h6','b','i','sub','sup','mark','hr','ol','dl','dt','dd',
  'pre','code','blockquote','table','caption','thead','tbody','tfoot','tr','th','td','details','summary','progress','meter']
const HTML_ATTRS=['class','id','style','type','placeholder','aria-label','value','data-action','data-input','data-output','disabled','checked',
  'title','lang','dir','role','for','open','min','max','step','selected','colspan','rowspan']

export function widgetHttpsUrl(raw){
  if(typeof raw!=='string'||raw.length>2048||/[\u0000-\u0020\u007f\\]/.test(raw)||!/^https:\/\//i.test(raw))return null
  try{
    const url=new URL(raw)
    return url.protocol==='https:'&&url.hostname&&!url.username&&!url.password&&!url.port?url.href:null
  }catch{return null}
}

// Link messages carry only an index. A widget never supplies a URL to the
// host at runtime and cannot navigate without a separate host confirmation.
export function widgetLinkMessage(event,source,token,links){
  const value=event.data
  if(event.source!==source||event.origin!=='null'||value?.channel!=='qijian-widget-link-v1'||value.token!==token||
    !Number.isInteger(value.index)||value.index<0||value.index>=links.length)return null
  return links[value.index]
}

// Templates are inert: user markup is not attached to the host DOM. Treat
// embedded styles as text and use the HTML allowlist on the remaining fragment.
export function prepareSandboxMarkup(source,sanitize,doc=document){
  const fragment=doc.createElement('template')
  fragment.innerHTML=source
  const embeddedStyles=[]
  for(const node of fragment.content.querySelectorAll('style')){
    if(node.namespaceURI!=='http://www.w3.org/1999/xhtml')continue
    const type=node.getAttribute('type')?.trim().toLowerCase()
    if(!type||type==='text/css')embeddedStyles.push({css:node.textContent||'',media:node.getAttribute('media')||''})
    node.remove()
  }
  const links=[]
  // Author hrefs never reach the iframe. Keep their label/classes, but
  // replace external navigation with a button handled by the parent.
  for(const node of fragment.content.querySelectorAll('[data-widget-link]'))node.removeAttribute('data-widget-link')
  for(const node of fragment.content.querySelectorAll('a[href],button[data-open-url]')){
    if(node.namespaceURI!=='http://www.w3.org/1999/xhtml')continue
    const url=widgetHttpsUrl(node.getAttribute(node.localName==='a'?'href':'data-open-url'))
    if(!url||links.length>=24)continue
    const button=doc.createElement('button')
    for(const attr of ['id','class','style','aria-label','title','disabled'])if(node.hasAttribute(attr))button.setAttribute(attr,node.getAttribute(attr))
    button.type='button'
    button.setAttribute('data-widget-link',String(links.length))
    links.push(url)
    button.append(...node.childNodes)
    node.replaceWith(button)
  }
  const html=sanitize(fragment.innerHTML,{
    ALLOWED_TAGS:HTML_TAGS,ALLOWED_ATTR:[...HTML_ATTRS,'data-widget-link'],ALLOW_DATA_ATTR:false,ALLOW_ARIA_ATTR:false,
    FORBID_TAGS:['script','style','iframe','object','embed','form','link','base','meta','svg','math','img'],
  })
  return {html,embeddedStyles,links}
}
// The parent must use sandbox="allow-scripts" without allow-same-origin.
// The iframe CSP separately suppresses remote styles, fonts and other loads,
// even when local layout CSS (including style attributes) sets a resource URL.
// This bootstrap only assigns stylesheet text and media within the iframe.
const encode=value=>JSON.stringify(value).replace(/</g,'\\u003c')
export function sandboxDocument({html,css,js,token,theme,realtime=false,embeddedStyles=[]}){
  const variables=Object.entries(theme).filter(([key,value])=>/^--(ink|surface|panel|accent|line|field|muted|font-family|radius|widget-page-background)$/.test(key)&&typeof value==='string'&&!/[{};<>&]/.test(value))
    .map(([key,value])=>key+':'+value).join(';')
  const worker=`
  const pending=new Map();let sequence=0;let eventSequence=0;let actionHandler,commandHandler,activeClick;
  const send=(op,key,value)=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});postMessage({kind:'request',id,op,key,value});});
  const emit=(click,kind,state)=>{
    if(!click||!['user_action','game_finished'].includes(kind))return false;
    try{if((JSON.stringify(state)||'').length>4096)return false;}catch{return false;}
    postMessage({kind:'realtime',event:kind,clickId:click,id:++eventSequence,state});
    return true;
  };
  const dialogs=new Map();let dialogSequence=0;
  const dialog=(kind,message,initial)=>new Promise(resolve=>{const id=++dialogSequence;dialogs.set(id,resolve);postMessage({kind:'dialog',id,dialog:kind,message:String(message??''),initial:String(initial??'')});});
  self.alert=message=>{void dialog('alert',message);};
  self.confirm=message=>{void dialog('confirm',message);return false;};
  self.prompt=(message,initial)=>{void dialog('prompt',message,initial);return null;};
  self.qijian=Object.freeze({get:key=>send('get',key),set:(key,value)=>send('set',key,value),context:()=>send('context'),
    alert:message=>dialog('alert',message),confirm:message=>dialog('confirm',message),prompt:(message,initial)=>dialog('prompt',message,initial),
    render:(key,value)=>postMessage({kind:'render',key,value:String(value)}),onAction:callback=>{actionHandler=callback;},
    emit:(kind,state)=>emit(activeClick,kind,state),onCommand:callback=>{commandHandler=callback;}});
  self.addEventListener('message',event=>{
    const m=event.data;if(m?.kind==='action'){
      activeClick=m.clickId;
      try{Promise.resolve(actionHandler?.(m.action,m.fields,(kind,state)=>emit(m.clickId,kind,state)))
        .catch(()=>{}).finally(()=>{if(activeClick===m.clickId)activeClick=null;});}catch{activeClick=null;}
      return;
    }
    if(m?.kind==='command'){try{Promise.resolve(commandHandler?.(m.command)).catch(()=>{});}catch{}return;}
    if(m?.kind==='dialog-result'){const resolve=dialogs.get(m.id);if(resolve){dialogs.delete(m.id);resolve(m.value);}return;}
    const item=pending.get(m?.id);if(!item)return;pending.delete(m.id);
    if(m.ok)item.resolve(m.value);else item.reject(Error(m.error));
  });
  `+js
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:; connect-src 'none'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'">
<style>:root{${variables}}body{margin:0;padding:5px;background:var(--widget-page-background,var(--surface));color:var(--ink);font:12px var(--font-family,system-ui)}button{color:inherit;background:var(--field);border:1px solid var(--line);border-radius:var(--radius,0px)}${pickerStyle}</style>
<script>
for(const block of ${encode([...embeddedStyles,{css,media:''}])}){
  if(!block.css)continue;
  const style=document.createElement('style');
  if(block.media)style.media=block.media;
  style.textContent=block.css;
  document.head.appendChild(style);
}
</script></head>
<body>${html}<script>${pickerBootstrap}</script><script>
const token=${encode(token)}, channel='qijian-widget-v1', realtimeChannel='qijian-widget-realtime-v1',realtime=${realtime===true};
const blob=URL.createObjectURL(new Blob([${encode(worker)}],{type:'text/javascript'}));
const worker=new Worker(blob); URL.revokeObjectURL(blob);
let count=0, tick=Date.now(), clickSequence=0;
const clicks=new Map();
function render(key,value){
  for(const el of document.querySelectorAll('[data-output],[data-input]')){
    if(el.dataset.output===key)el.textContent=value.slice(0,2048);
    if(el.dataset.input===key&&'value'in el)el.value=value.slice(0,2048);
  }
}
worker.onmessage=event=>{
  if(Date.now()-tick>10000){tick=Date.now();count=0;}
  if(++count>100){worker.terminate();return;}
  const m=event.data;
  if(m?.kind==='request'){parent.postMessage({channel,token,id:m.id,op:m.op,key:m.key,value:m.value},'*');return;}
  if(m?.kind==='render'&&typeof m.key==='string'&&typeof m.value==='string')render(m.key,m.value);
  if(m?.kind==='dialog'&&['alert','confirm','prompt'].includes(m.dialog)){
    window.__qijianPicker?.dialog(m.dialog,String(m.message||'').slice(0,2000),String(m.initial||'').slice(0,500),
      value=>worker.postMessage({kind:'dialog-result',id:m.id,value}));
    return;
  }
  if(realtime&&m?.kind==='realtime'){
    const click=clicks.get(m.clickId);
    if(!click||Date.now()-click.at>10000||!['user_action','game_finished'].includes(m.event)||click.used.has(m.event))return;
    try{if((JSON.stringify(m.state)||'').length>4096)return;}catch{return;}
    click.used.add(m.event);
    parent.postMessage({channel:realtimeChannel,token,id:m.id,clickId:m.clickId,kind:m.event,action:click.action,state:m.state},'*');
  }
};
window.addEventListener('message',event=>{
  const m=event.data;
  if(event.source!==parent||m?.token!==token)return;
  if(m.channel===channel){worker.postMessage(m);return;}
  const command=m.command;
  if(realtime&&m.channel===realtimeChannel&&m.kind==='command'&&command?.type==='widget_update'&&
    typeof command.key==='string'&&/^[A-Za-z0-9_-]{1,40}$/.test(command.key)&&typeof command.value==='string'&&command.value.length<=800){
    render(command.key,command.value);
    worker.postMessage({kind:'command',command});
  }
});
document.addEventListener('click',event=>{
 const link=event.target.closest('button[data-widget-link]');
 if(link){
   if(event.isTrusted&&!link.disabled)parent.postMessage({channel:'qijian-widget-link-v1',token,index:Number(link.dataset.widgetLink)},'*');
   return;
 }
 const target=event.target.closest('[data-action]');
 if(!target)return;
 const fields=Object.create(null);
 for(const el of [...document.querySelectorAll('[data-input]')].slice(0,30))fields[el.dataset.input]=String(el.value||'').slice(0,2048);
 let clickId=null;
 if(realtime&&event.isTrusted){
   clickId=++clickSequence;
   clicks.set(clickId,{at:Date.now(),action:target.dataset.action,used:new Set()});
   if(clicks.size>8)clicks.delete(clicks.keys().next().value);
 }
 worker.postMessage({kind:'action',action:target.dataset.action,fields,clickId});
});
</script></body></html>`
}
