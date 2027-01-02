// 真沙盒核心（2026-12-25 收敛）：聊天 HTML 预览与自定义微件共用一套。
// 助手按普通网页写法写（onclick / addEventListener / 定时器 / 表单），
// 脚本在 sandbox="allow-scripts"（永不给 allow-same-origin）的不透明源
// iframe 里真跑；CSP 禁外网/表单提交/嵌套框架。宿主桥只通 postMessage：
// 高度、状态、错误、全屏、主题、心跳。旧 data-action/qijian.onAction
// 协议由桥内兼容垫片兜底（见 bridge 末段），存量卡清零后删垫片。
import {pickerBootstrap,pickerStyle} from './widgetPicker.mjs'

export const SANDBOX_CHANNEL='qijian-sandbox-v2'
// 内联整体展开的上限：超出时允许卡内滚动，并提供全屏入口。
export const SANDBOX_MAX_INLINE_HEIGHT=3200
const SANDBOX_MIN_HEIGHT=48

export function normalizeSandboxConfig(input){
  // config 缺失/损坏绝不拿便利贴样本冒充原组件：抛错由上层走 broken 恢复。
  if(!input || typeof input!=='object' || Array.isArray(input))throw Error('微件配置损坏或缺失')
  const out={}
  for(const [key,limit] of [['html',16000],['css',10000],['js',20000]]){
    if(input[key]!==undefined&&(typeof input[key]!=='string'||input[key].length>limit))throw Error('微件 '+key+' 格式或长度无效')
    out[key]=input[key] || ''
  }
  if(!out.html)throw Error('缺少微件 HTML')
  if(input.realtime===true)out.realtime=true
  return out
}

export function widgetHttpsUrl(raw){
  if(typeof raw!=='string'||raw.length>2048||/[\u0000-\u0020\u007f\\]/.test(raw)||!/^https:\/\//i.test(raw))return null
  try{
    const url=new URL(raw)
    return url.protocol==='https:'&&url.hostname&&!url.username&&!url.password&&!url.port?url.href:null
  }catch{return null}
}

// 宿主侧消息验真：必须来自本卡 iframe（event.source 身份）、不透明源
// （origin 'null'）、token 与本代一致；消息只当数据，绝不进宿主 DOM。
// 伪造来源/旧代/畸形字段一律返回 null。
const KINDS=new Set(['ready','height','error','blocked','heartbeat','request','link','dialog','realtime','fullscreen'])
export function parseSandboxMessage(event,source,token){
  const data=event?.data
  if(!source||event.source!==source||event.origin!=='null'||!data||typeof data!=='object')return null
  if(data.channel!==SANDBOX_CHANNEL||data.token!==token||!KINDS.has(data.kind))return null
  switch(data.kind){
    case 'ready': case 'heartbeat': case 'fullscreen': return {kind:data.kind}
    case 'height': return Number.isFinite(data.height)&&data.height>=0?{kind:'height',height:Math.min(Math.ceil(data.height),20000)}:null
    case 'error': case 'blocked':
      return typeof data.message==='string'&&data.message?{kind:data.kind,message:data.message.slice(0,500)}:null
    case 'request':
      return Number.isSafeInteger(data.id)&&['context','get','set'].includes(data.op)?data:null
    case 'link':
      return Number.isInteger(data.index)&&data.index>=0&&data.index<24?{kind:'link',index:data.index}:null
    case 'dialog':
      return Number.isSafeInteger(data.id)&&['alert','confirm','prompt'].includes(data.dialog)
        ?{kind:'dialog',id:data.id,dialog:data.dialog,message:String(data.message??'').slice(0,2000),initial:String(data.initial??'').slice(0,500)}:null
    case 'realtime': return data
    default: return null
  }
}

export function clampInlineHeight(height){
  if(!Number.isFinite(height))return SANDBOX_MIN_HEIGHT
  return Math.max(SANDBOX_MIN_HEIGHT,Math.min(Math.ceil(height),SANDBOX_MAX_INLINE_HEIGHT))
}

// 状态键：内容哈希（FNV-1a 双路）——同一张卡重开/重渲染认同一份状态，
// 内容改了就是新卡。只作本地存储键，不作安全用途。
export function sandboxStateKey(owner,source){
  let a=0x811c9dc5,b=0x01000193
  const text=String(source||'')
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i)
    a=Math.imul(a^code,0x01000193)>>>0
    b=Math.imul(b+code,0x85ebca6b)>>>0
  }
  return 'ai-home.sandboxCard.'+encodeURIComponent(String(owner||'shared'))+'.'+a.toString(16)+'-'+b.toString(16)+'-'+text.length
}

// realtime 指令游标：generation/contentKey 是边界。卡重载或内容更新
// 后新一代 iframe 没收到过旧 widget_update，必须重发状态——按 key
// 只重发每键最新一条（状态语义，不重放过期中间值）；无 key 的指令
// 原样重发。边界内新指令按序逐条发，不丢不重。
export function planCommandFlush(commands,sentCount,boundaryChanged){
  const list=Array.isArray(commands)?commands:[]
  if(!boundaryChanged){
    const from=Math.max(0,Math.min(Number(sentCount)||0,list.length))
    return {send:list.slice(from),sentCount:list.length}
  }
  const latestByKey=new Map()
  list.forEach((command,index)=>{
    const key=command&&typeof command==='object'&&typeof command.key==='string'?'k:'+command.key:'i:'+index
    latestByKey.set(key,{command,index})
  })
  const send=[...latestByKey.values()].sort((a,b)=>a.index-b.index).map(row=>row.command)
  return {send,sentCount:list.length}
}

// 洪泛限流：心跳/ready 是存活信号，永不计洪泛、永不被丢——活跃
// 动画卡靠心跳证明没死循环，丢心跳会误判死。height 单独限频
// （动画每帧改高不算洪泛），其余消息才走总量闸。
export function createSandboxFloodGate({limit=400,windowMs=10000,heightIntervalMs=100}={}){
  let flood=0,windowStart=0,lastHeightAt=-Infinity
  return {
    admit(kind,now=Date.now()){
      if(kind==='heartbeat'||kind==='ready')return 'accept'
      if(kind==='height'){
        if(now-lastHeightAt<heightIntervalMs)return 'height-throttled'
        lastHeightAt=now
        return 'accept'
      }
      if(now-windowStart>windowMs){windowStart=now;flood=0}
      return ++flood>limit?'drop':'accept'
    },
  }
}

const encode=value=>JSON.stringify(value).replace(/</g,'\\u003c')
const escapeAttr=value=>String(value||'').replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;')
const THEME_VAR=/^--(ink|surface|panel|accent|line|field|muted|font-family|radius|widget-page-background|text-primary|text-secondary|bg-surface|bg-subtle|surface-elevated|accent-color|border-color|divider-color|scheme)$/
function themeVariables(theme){
  return Object.entries(theme||{})
    .filter(([key,value])=>THEME_VAR.test(key)&&typeof value==='string'&&value.length<=200&&!/[{};<>&]/.test(value))
    .map(([key,value])=>key+':'+value).join(';')
}

const CSP="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'"

// 桥脚本：先于作者内容注入。无模板字面量/反引号，可直接拼进文档。
// 职责：错误上报、高度上报、心跳、qijian API、主题/模式接收、
// 表单与链接拦截、旧 data-action 兼容垫片（末段，存量清零后删）。
function bridgeScript(token,initialState,realtime){
  return `(function(){
var TOKEN=${encode(token)},CHANNEL=${encode(SANDBOX_CHANNEL)},REALTIME=${realtime===true};
var post=function(kind,extra){var m={channel:CHANNEL,token:TOKEN,kind:kind};if(extra)for(var k in extra)m[k]=extra[k];parent.postMessage(m,'*');};
// 错误可见：抛错/未处理拒绝/CSP 拦截都回宿主显示，不再装活。
var errorCount=0,blockedCount=0;
var reportError=function(message){if(errorCount>=8)return;errorCount++;post('error',{message:String(message||'脚本出错').slice(0,500)});};
window.addEventListener('error',function(e){reportError(e.message||(e.error&&e.error.message)||'脚本出错');});
window.addEventListener('unhandledrejection',function(e){var r=e.reason;reportError((r&&r.message)||String(r||'未处理的异步错误'));});
document.addEventListener('securitypolicyviolation',function(e){
  if(blockedCount>=4)return;blockedCount++;
  post('blocked',{message:'已拦截外部资源/联网（'+(e.violatedDirective||'csp')+'），卡片只能用内联内容与 data: 图片'});
});
// 普通内容仍整体展开；作者写死 viewport/隐藏溢出或高度封顶时，
// 只给实际溢出的根滚动容器恢复原生滚动，不改作者的内部控件。
var lastHeight=0,lastHeightAt=0,heightTimer=0;
var measure=function(){
  var body=document.body;if(!body)return;
  var root=document.documentElement;
  var bodyOverflow=body.scrollHeight>body.clientHeight+2;
  var lockBody=body.classList.contains('qj-scroll-body')||/^(hidden|clip)$/.test(getComputedStyle(body).overflowY);
  if(body.classList.contains('qj-scroll-body')!==(bodyOverflow&&lockBody))
    body.classList.toggle('qj-scroll-body',bodyOverflow&&lockBody);
  var rootOverflow=root.scrollHeight>root.clientHeight+2;
  if(root.classList.contains('qj-scroll-root')!==rootOverflow)
    root.classList.toggle('qj-scroll-root',rootOverflow);
  var cs=getComputedStyle(body);
  var h=body.getBoundingClientRect().height+(parseFloat(cs.marginTop)||0)+(parseFloat(cs.marginBottom)||0);
  if(!h||Math.abs(h-lastHeight)<=1)return;
  // 动画每帧改高时限频上报（尾随最新值），不刷爆宿主洪泛闸。
  var now=Date.now(),wait=100-(now-lastHeightAt);
  if(wait>0){clearTimeout(heightTimer);heightTimer=setTimeout(measure,wait);return;}
  lastHeight=h;lastHeightAt=now;post('height',{height:h});
};
var schedule=function(){requestAnimationFrame(measure);};
if(window.ResizeObserver){var ro=new ResizeObserver(schedule);ro.observe(document.documentElement);}
document.addEventListener('DOMContentLoaded',function(){
  if(document.body&&window.ResizeObserver)ro.observe(document.body);
  if(window.MutationObserver)new MutationObserver(schedule).observe(document.body,{childList:true,subtree:true,characterData:true,attributes:true});
  schedule();
});
window.addEventListener('load',schedule);
window.addEventListener('resize',schedule);
// 心跳：宿主据此熔断死循环（同步阻塞时心跳停，宿主卸载本卡）。
setInterval(function(){post('heartbeat');measure();},1000);
// 请求/响应（get/set/context、对话框）
var pending=new Map(),sequence=0,dialogs=new Map(),dialogSequence=0;
var request=function(op,key,value){return new Promise(function(resolve,reject){
  var id=++sequence,timer=setTimeout(function(){pending.delete(id);reject(Error('卡片数据请求超时'));},15000);
  pending.set(id,{resolve:resolve,reject:reject,timer:timer});
  try{post('request',{id:id,op:op,key:key,value:value});}
  catch(e){clearTimeout(timer);pending.delete(id);reject(e);}
});};
var dialog=function(kind,message,initial){return new Promise(function(resolve){
  if(window.__qijianPicker&&window.__qijianPicker.dialog){
    window.__qijianPicker.dialog(kind,String(message==null?'':message).slice(0,2000),String(initial==null?'':initial).slice(0,500),resolve);
    return;
  }
  var id=++dialogSequence;dialogs.set(id,resolve);
  post('dialog',{id:id,dialog:kind,message:String(message==null?'':message),initial:String(initial==null?'':initial)});
});};
// 状态快照：宿主注入初值，setState 合并后立即回存；等待回执才算保存成功。
var state=${encode(initialState&&typeof initialState==='object'?initialState:{})};
delete state.qijianState;
var persistState=function(){
  var receipt=request('set','qijianState',state);
  receipt.catch(function(error){reportError('状态保存失败：'+(error&&error.message||error));});
  return receipt;
};
var actionHandler=null,commandHandler=null,activeClick=null,clickSequence=0,eventSequence=0;
var emit=function(kind,stateValue){
  if(!REALTIME||!activeClick||(kind!=='user_action'&&kind!=='game_finished'))return false;
  try{if((JSON.stringify(stateValue)||'').length>4096)return false;}catch(e){return false;}
  post('realtime',{event:kind,clickId:activeClick.id,id:++eventSequence,action:activeClick.action,state:stateValue});
  return true;
};
var render=function(key,value){
  var text=String(value==null?'':value).slice(0,2048);
  var nodes=document.querySelectorAll('[data-output],[data-input]');
  for(var i=0;i<nodes.length;i++){
    if(nodes[i].dataset.output===key)nodes[i].textContent=text;
    if(nodes[i].dataset.input===key&&'value' in nodes[i])nodes[i].value=text;
  }
};
var themeVars={};
window.qijian=Object.freeze({
  get theme(){return themeVars;},
  state:state,
  // 单一状态源：state/setState 与 get/set 是同一份状态，混用互通。
  setState:function(patch){if(patch&&typeof patch==='object')for(var k in patch){if(patch[k]===undefined)delete state[k];else state[k]=patch[k];}schedule();return persistState();},
  get:function(key){
    if(key==='qijianState')return Promise.resolve(Object.assign({},state));
    if(Object.prototype.hasOwnProperty.call(state,key))return Promise.resolve(state[key]);
    return request('get',key).then(function(v){if(v!==null&&v!==undefined)state[key]=v;return v;});
  },
  set:function(key,value){
    if(key==='qijianState'){
      if(!value||typeof value!=='object'||Array.isArray(value))return Promise.reject(Error('微件状态必须是对象'));
      var next=Object.assign({},value);
      for(var k in state)delete state[k];
      for(var k2 in next)state[k2]=next[k2];
      schedule();return persistState();
    }
    if(value===undefined)delete state[key];else state[key]=value;
    schedule();
    return request('set',key,value);
  },
  context:function(){return request('context');},
  alert:function(message){return dialog('alert',message);},
  confirm:function(message){return dialog('confirm',message);},
  prompt:function(message,initial){return dialog('prompt',message,initial);},
  render:render,
  onAction:function(callback){actionHandler=callback;},
  onCommand:function(callback){commandHandler=callback;},
  emit:emit,
  requestFullscreen:function(){post('fullscreen');}
});
// 同步 alert 走主题对话框（不阻塞）；confirm/prompt 同步版无法等结果，
// 返回取消值——需要结果请用 await qijian.confirm/prompt（工具说明已写明）。
window.alert=function(message){void dialog('alert',message);};
window.confirm=function(){return false;};
window.prompt=function(){return null;};
// 宿主下发：主题变量（不重载）、全屏/内联模式、请求响应、组件指令。
window.addEventListener('message',function(event){
  if(event.source!==parent)return;
  var m=event.data;if(!m||m.channel!==CHANNEL||m.token!==TOKEN)return;
  if(m.kind==='theme'&&m.vars&&typeof m.vars==='object'){
    for(var k in m.vars){if(/^--[a-z-]+$/.test(k)&&typeof m.vars[k]==='string'&&!/[{};<>&]/.test(m.vars[k]))document.documentElement.style.setProperty(k,m.vars[k]);}
    if(m.vars['--scheme']==='dark'||m.vars['--scheme']==='light')document.documentElement.style.colorScheme=m.vars['--scheme'];
    themeVars=m.vars;schedule();return;
  }
  if(m.kind==='mode'){document.documentElement.classList.toggle('qj-full',m.mode==='fullscreen');document.documentElement.classList.toggle('qj-fill',m.mode==='fill');schedule();return;}
  if(m.kind==='response'){
    var item=pending.get(m.id);if(!item)return;clearTimeout(item.timer);pending.delete(m.id);
    if(m.ok)item.resolve(m.value);else item.reject(Error(m.error||'请求失败'));
    return;
  }
  if(m.kind==='dialog-result'){
    var resolve=dialogs.get(m.id);if(resolve){dialogs.delete(m.id);resolve(m.value);}
    return;
  }
  if(m.kind==='command'&&m.command&&m.command.type==='widget_update'&&typeof m.command.key==='string'&&typeof m.command.value==='string'){
    render(m.command.key,m.command.value.slice(0,800));
    if(commandHandler){try{Promise.resolve(commandHandler(m.command)).catch(reportError);}catch(e){reportError(e&&e.message);}}
  }
});
// 链接与表单：不许卡片自己导航/提交；外链经宿主确认打开。
document.addEventListener('click',function(event){
  var link=event.target.closest?event.target.closest('button[data-widget-link]'):null;
  if(link){if(event.isTrusted&&!link.disabled)post('link',{index:Number(link.dataset.widgetLink)});return;}
  var anchor=event.target.closest?event.target.closest('a[href]'):null;
  if(anchor){
    event.preventDefault();
    var href=anchor.getAttribute('href')||'';
    if(href.charAt(0)==='#'){
      // srcdoc 的相对链接以外层页面为基址，不能让浏览器自行导航。
      var id=href.slice(1);try{id=decodeURIComponent(id);}catch(e){}
      var destination=document.getElementById(id)||[].slice.call(document.getElementsByName(id)).find(function(node){return node.localName==='a';});
      if(destination)destination.scrollIntoView();
      else if(!id)window.scrollTo(0,0);
    }
  }
},true);
document.addEventListener('submit',function(event){event.preventDefault();schedule();},true);
// 旧协议兼容垫片（删除条件：存量 data-action 卡清零且工具说明不再提旧协议）：
// data-action 点击 -> onAction(action, fields, emit)；data-input/output 由 render 回写；
// 初值按状态键预填 data-input/data-output，存量双按钮卡不改内容直接活。
var collectFields=function(){
  var fields=Object.create(null);
  var nodes=[].slice.call(document.querySelectorAll('[data-input]')).slice(0,30);
  for(var i=0;i<nodes.length;i++)fields[nodes[i].dataset.input]=String(nodes[i].value||'').slice(0,2048);
  return fields;
};
document.addEventListener('click',function(event){
  var target=event.target.closest?event.target.closest('[data-action]'):null;
  if(REALTIME&&event.isTrusted){
    var action=target?target.dataset.action:((event.target.closest&&event.target.closest('button'))?(event.target.closest('button').id||'button'):'click');
    activeClick={id:++clickSequence,action:String(action||'click').slice(0,80)};
    var mine=activeClick;setTimeout(function(){if(activeClick===mine)activeClick=null;},0);
  }
  if(!target||!actionHandler)return;
  var click=activeClick;
  try{
    Promise.resolve(actionHandler(target.dataset.action,collectFields(),function(kind,s){
      var keep=activeClick;activeClick=click;var ok=emit(kind,s);activeClick=keep;return ok;
    })).catch(reportError).finally(schedule);
  }catch(e){reportError(e&&e.message);}
});
document.addEventListener('DOMContentLoaded',function(){
  for(var key in state){
    if(key==='qijianState')continue;
    var nodes=document.querySelectorAll('[data-output],[data-input]');
    for(var i=0;i<nodes.length;i++){
      if(nodes[i].dataset.output===key&&!nodes[i].textContent)nodes[i].textContent=String(state[key]==null?'':state[key]).slice(0,2048);
      if(nodes[i].dataset.input===key&&'value' in nodes[i]&&!nodes[i].value)nodes[i].value=String(state[key]==null?'':state[key]).slice(0,2048);
    }
  }
  post('ready');measure();
});
})();`
}

const SCROLL_FALLBACK_STYLE=`
html.qj-full,html.qj-fill,html.qj-scroll-root{overflow-x:hidden!important;overflow-y:auto!important}
html.qj-scroll-root{touch-action:pan-y pinch-zoom}
html body.qj-scroll-body{overflow-x:hidden!important;overflow-y:auto!important;touch-action:pan-y pinch-zoom}
`

const BASE_STYLE=`
html{overflow:hidden;overflow-wrap:anywhere}
body{margin:0;padding:12px;background:var(--widget-page-background,transparent);color:var(--ink,#222);
  font:14px/1.55 var(--font-family,system-ui,sans-serif)}
*,*::before,*::after{box-sizing:border-box}
img,svg,video{max-width:100%;height:auto}
button,input,textarea,select{font:inherit;color:inherit}
button{appearance:none;border:1px solid var(--line,#ccc);background:var(--field,transparent);
  border-radius:var(--radius,10px);padding:7px 12px;cursor:pointer;min-height:36px}
button:active{transform:translateY(1px)}
button:disabled{opacity:.5;cursor:default}
input,textarea,select{border:1px solid var(--line,#ccc);background:var(--field,transparent);
  border-radius:var(--radius,10px);padding:7px 10px}
a{color:var(--accent,inherit)}
`

// 组装沙盒文档。prepared 由宿主 DOM 清洗得到 {html,styles,scripts,links,
// bodyClass,bodyStyle}；作者脚本原样进文档（普通网页写法），只剥导航/
// 嵌套/外链资源。js 为微件独立 JS 字段，排在作者内联脚本之后执行。
export function buildSandboxDocument({prepared,css='',js='',token,theme={},initialState={},realtime=false}){
  const styles=(prepared?.styles||[]).map(block=>
    '<style'+(block.media?' media="'+escapeAttr(block.media)+'"':'')+'>'+String(block.css||'').replace(/<\/style/gi,'<\\/style')+'</style>').join('')
  const authorCss=css?'<style>'+String(css).replace(/<\/style/gi,'<\\/style')+'</style>':''
  const scripts=(prepared?.scripts||[]).map(script=>
    '<script'+(script.type?' type="'+escapeAttr(script.type)+'"':'')+'>'+String(script.code||'').replace(/<\/script/gi,'<\\/script')+'</script>').join('\n')
  const widgetJs=js?'<script>'+String(js).replace(/<\/script/gi,'<\\/script')+'</script>':''
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
    +'<meta name="viewport" content="width=device-width,initial-scale=1">'
    +'<meta http-equiv="Content-Security-Policy" content="'+CSP+'">'
    +'<style>:root{'+themeVariables(theme)+'}'+BASE_STYLE+pickerStyle+'</style>'
    +styles+authorCss+'<style>'+SCROLL_FALLBACK_STYLE+'</style></head>'
    +'<body'+(prepared?.bodyClass?' class="'+escapeAttr(prepared.bodyClass)+'"':'')
    +(prepared?.bodyStyle?' style="'+escapeAttr(prepared.bodyStyle)+'"':'')+'>'
    +'<script>'+bridgeScript(token,initialState,realtime)+'</script>'
    +'<script>'+pickerBootstrap+'</script>'
    +(prepared?.html||'')
    +scripts+widgetJs
    +'</body></html>'
}

// 可信容器只做浏览器强制的导航边界，不保存任何业务数据。
// frame-src 'none' 允许初始 srcdoc，却阻断其后该子框自行导航到网络地址；
// 普通网页浏览器仍可使用独立 WebBrowser，不受此局部 CSP 影响。
export function buildSandboxContainer(input){
  const content=buildSandboxDocument(input),token=encode(input.token),channel=encode(SANDBOX_CHANNEL)
  return '<!doctype html><html><head><meta charset="utf-8">'
    +'<meta http-equiv="Content-Security-Policy" content="'+CSP+'">'
    +'<style>html,body,iframe{margin:0;width:100%;height:100%;padding:0;border:0;overflow:hidden}iframe{display:block}</style></head>'
    +'<body><iframe title="卡片内容" sandbox="allow-scripts" referrerpolicy="no-referrer"></iframe><script>(function(){'
    +'var child=document.querySelector("iframe"),token='+token+',channel='+channel+';'
    +'window.addEventListener("message",function(e){var m=e.data;if(!m||m.channel!==channel||m.token!==token)return;'
    +'if(e.source===child.contentWindow&&e.origin==="null")parent.postMessage(m,"*");'
    +'else if(e.source===parent)child.contentWindow.postMessage(m,"*");});'
    +'document.addEventListener("securitypolicyviolation",function(e){if(e.violatedDirective==="frame-src")parent.postMessage({channel:channel,token:token,kind:"blocked",message:"已拦截卡片自行导航；外部网页必须经宿主确认。"},"*");});'
    +'child.srcdoc='+encode(content)+';})();</script></body></html>'
}
