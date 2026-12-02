export const sampleWidget=Object.freeze({
  html:'<p>便利贴</p><textarea data-input="note" aria-label="便签"></textarea><button data-action="save">保存</button><small data-output="status"></small>',
  css:'textarea{box-sizing:border-box;width:100%;resize:vertical;background:var(--field);color:var(--ink);border:1px solid var(--line)} p{margin:0 0 4px}',
  js:`qijian.get("note").then(value=>qijian.render("note",value||"")); qijian.onAction(async (action, fields)=>{if(action==="save"){await qijian.set("note",fields.note||""); qijian.render("status","已保存");}});`,
})
export function normalizeSandboxConfig(input){
  if(!input || typeof input!=='object')return {...sampleWidget}
  const out={}
  for(const [key,limit] of [['html',8000],['css',5000],['js',10000]]){
    if(input[key]!==undefined&&(typeof input[key]!=='string'||input[key].length>limit))throw Error('微件 '+key+' 格式或长度无效')
    out[key]=input[key] || ''
  }
  if(!out.html)throw Error('缺少微件 HTML')
  return out
}
const encode=value=>JSON.stringify(value).replace(/</g,'\\u003c')
export function sandboxDocument({html,css,js,token,theme}){
  const variables=Object.entries(theme).filter(([key,value])=>/^--(ink|surface|line|field|muted|font-family|radius)$/.test(key)&&typeof value==='string'&&!/[{};<>&]/.test(value))
    .map(([key,value])=>key+':'+value).join(';')
  const worker=`
  const pending=new Map();let sequence=0;let actionHandler;
  const send=(op,key,value)=>new Promise((resolve,reject)=>{const id=++sequence;pending.set(id,{resolve,reject});postMessage({kind:'request',id,op,key,value});});
  self.qijian=Object.freeze({get:key=>send('get',key),set:(key,value)=>send('set',key,value),context:()=>send('context'),
    render:(key,value)=>postMessage({kind:'render',key,value:String(value)}),onAction:callback=>{actionHandler=callback;}});
  self.addEventListener('message',event=>{
    const m=event.data;if(m?.kind==='action'){actionHandler?.(m.action,m.fields);return;}
    const item=pending.get(m?.id);if(!item)return;pending.delete(m.id);
    if(m.ok)item.resolve(m.value);else item.reject(Error(m.error));
  });
  `+js
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; worker-src blob:; connect-src 'none'; img-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'">
<style>:root{${variables}}body{margin:0;padding:5px;background:var(--surface);color:var(--ink);font:12px var(--font-family,system-ui)}button{color:inherit;background:var(--field);border:1px solid var(--line);border-radius:var(--radius,0px)}${css.replace(/[<>]/g,'')}</style></head>
<body>${html}<script>
const token=${encode(token)}, channel='qijian-widget-v1';
const blob=URL.createObjectURL(new Blob([${encode(worker)}],{type:'text/javascript'}));
const worker=new Worker(blob); URL.revokeObjectURL(blob);
let count=0, tick=Date.now();
worker.onmessage=event=>{
  if(Date.now()-tick>10000){tick=Date.now();count=0;}
  if(++count>100){worker.terminate();return;}
  const m=event.data;
  if(m?.kind==='request'){parent.postMessage({channel,token,id:m.id,op:m.op,key:m.key,value:m.value},'*');return;}
  if(m?.kind==='render'&&typeof m.key==='string'&&typeof m.value==='string'){
    for(const el of document.querySelectorAll('[data-output],[data-input]')){
      if(el.dataset.output===m.key)el.textContent=m.value.slice(0,2048);
      if(el.dataset.input===m.key&&'value'in el)el.value=m.value.slice(0,2048);
    }
  }
};
window.addEventListener('message',event=>{if(event.source===parent&&event.data?.channel===channel&&event.data.token===token)worker.postMessage(event.data);});
document.addEventListener('click',event=>{
 const target=event.target.closest('[data-action]');
 if(!target)return;
 const fields=Object.create(null);
 for(const el of [...document.querySelectorAll('[data-input]')].slice(0,30))fields[el.dataset.input]=String(el.value||'').slice(0,2048);
 worker.postMessage({kind:'action',action:target.dataset.action,fields});
});
</script></body></html>`
}
