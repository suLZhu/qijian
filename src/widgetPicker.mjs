// 37：自定义组件 iframe 内的原生选择框（月份/日期/时间/下拉）与
// alert/confirm 在安卓上是白色系统弹窗，不跟主题。这里注入自绘选择器：
// 颜色只用宿主注入的主题变量（素纸/夜白随变量走），选完回填 value 并
// 触发 input/change，组件原有监听照常收到。
export const pickerStyle = `
.qj-pick-scrim{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:12px;box-sizing:border-box;background:color-mix(in srgb,var(--ink,#111) 32%,transparent);font-family:var(--font-family,system-ui)}
.qj-pick-panel{box-sizing:border-box;width:min(92vw,340px);max-height:92dvh;overflow:auto;background:var(--panel,var(--surface,#fff));color:var(--ink,#111);border:1px solid var(--line,#ddd);border-radius:var(--radius,10px);padding:14px;font-size:14px}
.qj-pick-title{font-size:15px;font-weight:650;margin:0 0 10px}
.qj-pick-head{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px}
.qj-pick-head b{font-size:14px;font-weight:650}
.qj-pick-nav{display:flex;gap:6px}
.qj-pick-nav button,.qj-pick-actions button{appearance:none;border:1px solid var(--line,#ddd);background:var(--field,transparent);color:var(--ink,#111);border-radius:var(--radius,8px);min-width:36px;min-height:36px;padding:4px 10px;font:inherit;cursor:pointer}
.qj-pick-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.qj-pick-days{display:grid;grid-template-columns:repeat(7,1fr);gap:4px}
.qj-pick-week{display:grid;grid-template-columns:repeat(7,1fr);gap:4px;color:var(--muted,#888);font-size:11px;text-align:center;margin-bottom:4px}
.qj-pick-cell{appearance:none;border:1px solid transparent;background:transparent;color:var(--ink,#111);border-radius:var(--radius,8px);min-height:38px;padding:4px 2px;font:inherit;cursor:pointer}
.qj-pick-cell:hover:not(:disabled){border-color:var(--line,#ddd)}
.qj-pick-cell[aria-pressed="true"]{background:var(--accent,var(--ink,#111));color:var(--panel,var(--surface,#fff));font-weight:650}
.qj-pick-cell:disabled{opacity:.32;cursor:not-allowed}
.qj-pick-cell.qj-pick-today{border-color:var(--accent,var(--line,#ddd))}
.qj-pick-cols{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.qj-pick-col{max-height:190px;overflow:auto;border:1px solid var(--line,#ddd);border-radius:var(--radius,8px);padding:4px;display:grid;gap:2px;align-content:start}
.qj-pick-col .qj-pick-cell{min-height:34px}
.qj-pick-list{display:grid;gap:2px;max-height:300px;overflow:auto}
.qj-pick-option{appearance:none;text-align:left;border:1px solid transparent;background:transparent;color:var(--ink,#111);border-radius:var(--radius,8px);min-height:40px;padding:8px 10px;font:inherit;cursor:pointer}
.qj-pick-option[aria-pressed="true"]{background:var(--field,transparent);border-color:var(--accent,var(--line,#ddd));font-weight:650}
.qj-pick-option:disabled{opacity:.32;cursor:not-allowed}
.qj-pick-actions{display:flex;justify-content:flex-end;gap:8px;margin-top:12px}
.qj-pick-actions .qj-pick-ok{font-weight:650;border-color:var(--accent,var(--line,#ddd))}
.qj-pick-actions .qj-pick-clear{margin-right:auto}
.qj-pick-msg{white-space:pre-wrap;overflow-wrap:anywhere;color:var(--muted,#666);margin:0;line-height:1.5}
.qj-pick-input{box-sizing:border-box;width:100%;margin-top:10px;padding:8px;border:1px solid var(--line,#ddd);border-radius:var(--radius,8px);background:var(--field,transparent);color:var(--ink,#111);font:inherit}
`

// 注入 iframe 主线程的拦截脚本。无模板字面量/反引号，可直接拼进文档。
export const pickerBootstrap = `
(function(){
  var TYPES={month:1,date:1,time:1,'datetime-local':1,week:1};
  var pad=function(n){return String(n).padStart(2,'0')};
  var scrim=null,panel=null,state=null,dialogQueue=[],dialogBusy=false;
  function ensure(){
    if(scrim)return;
    scrim=document.createElement('div');scrim.className='qj-pick-scrim';scrim.hidden=true;
    panel=document.createElement('div');panel.className='qj-pick-panel';panel.setAttribute('role','dialog');panel.setAttribute('aria-modal','true');
    scrim.appendChild(panel);document.body.appendChild(scrim);
    scrim.addEventListener('click',function(e){if(e.target===scrim)close(false)});
    document.addEventListener('keydown',function(e){if(!scrim.hidden&&e.key==='Escape'){e.preventDefault();close(false)}},true);
  }
  function el(tag,cls,text){var n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n}
  function btn(cls,text,fn){var b=el('button',cls,text);b.type='button';b.addEventListener('click',fn);return b}
  function close(commit){
    if(!state)return;
    var s=state;var value=commit?s.result():s.cancelValue;state=null;scrim.hidden=true;panel.textContent='';
    if(s.onDone)s.onDone(value);
    else if(commit&&s.el){s.el.value=value;s.el.dispatchEvent(new Event('input',{bubbles:true}));s.el.dispatchEvent(new Event('change',{bubbles:true}));}
    if(s.el&&s.el.focus)s.el.focus();
    dialogBusy=false;nextDialog();
  }
  function actions(clearable){
    var row=el('div','qj-pick-actions');
    if(clearable)row.appendChild(btn('qj-pick-clear','清除',function(){if(state){state.result=function(){return ''};close(true)}}));
    row.appendChild(btn('','取消',function(){close(false)}));
    row.appendChild(btn('qj-pick-ok','确定',function(){close(true)}));
    return row;
  }
  function head(title,prev,next){
    var row=el('div','qj-pick-head');row.appendChild(el('b','',title));
    var nav=el('div','qj-pick-nav');
    if(prev)nav.appendChild(btn('','‹',prev));
    if(next)nav.appendChild(btn('','›',next));
    row.appendChild(nav);return row;
  }
  function inRange(value){
    var min=state.el&&state.el.min,max=state.el&&state.el.max;
    return (!min||value>=min)&&(!max||value<=max);
  }
  function renderMonth(){
    panel.textContent='';
    panel.appendChild(el('p','qj-pick-title','设置月份'));
    panel.appendChild(head(state.y+' 年',function(){state.y--;renderMonth()},function(){state.y++;renderMonth()}));
    var grid=el('div','qj-pick-grid');
    for(var m=1;m<=12;m++)(function(m){
      var value=state.y+'-'+pad(m);
      var cell=btn('qj-pick-cell',m+'月',function(){state.m=m;renderMonth()});
      cell.setAttribute('aria-pressed',String(state.m===m));
      cell.disabled=!inRange(value);
      grid.appendChild(cell);
    })(m);
    panel.appendChild(grid);
    panel.appendChild(actions(!(state.el&&state.el.required)));
  }
  function renderCalendar(withTime){
    panel.textContent='';
    panel.appendChild(el('p','qj-pick-title',withTime?'设置日期时间':'设置日期'));
    var first=new Date(state.y,state.m-1,1),days=new Date(state.y,state.m,0).getDate();
    var lead=(first.getDay()+6)%7,today=new Date();
    panel.appendChild(head(state.y+' 年 '+state.m+' 月',
      function(){state.m--;if(state.m<1){state.m=12;state.y--}renderCalendar(withTime)},
      function(){state.m++;if(state.m>12){state.m=1;state.y++}renderCalendar(withTime)}));
    var week=el('div','qj-pick-week');
    ['一','二','三','四','五','六','日'].forEach(function(d){week.appendChild(el('span','',d))});
    panel.appendChild(week);
    var grid=el('div','qj-pick-days');
    for(var i=0;i<lead;i++)grid.appendChild(el('span'));
    for(var d=1;d<=days;d++)(function(d){
      var value=state.y+'-'+pad(state.m)+'-'+pad(d);
      var cell=btn('qj-pick-cell',String(d),function(){state.d=d;renderCalendar(withTime)});
      cell.setAttribute('aria-pressed',String(state.d===d));
      if(today.getFullYear()===state.y&&today.getMonth()+1===state.m&&today.getDate()===d)cell.classList.add('qj-pick-today');
      cell.disabled=!inRange(withTime?value+'T'+pad(state.hh)+':'+pad(state.mm):value);
      grid.appendChild(cell);
    })(d);
    panel.appendChild(grid);
    if(withTime)panel.appendChild(timeCols(function(){renderCalendar(true)}));
    panel.appendChild(actions(!(state.el&&state.el.required)));
  }
  function timeCols(rerender){
    var cols=el('div','qj-pick-cols');
    var step=state.el&&Number(state.el.step)>0?Math.max(1,Math.round(Number(state.el.step)/60)):1;
    var mk=function(label,values,current,pick){
      var col=el('div','qj-pick-col');col.setAttribute('aria-label',label);
      values.forEach(function(v){
        var cell=btn('qj-pick-cell',pad(v),function(){pick(v);rerender()});
        cell.setAttribute('aria-pressed',String(current===v));
        col.appendChild(cell);
        if(current===v)setTimeout(function(){cell.scrollIntoView({block:'center'})},0);
      });
      return col;
    };
    var hours=[],mins=[];
    for(var h=0;h<24;h++)hours.push(h);
    for(var m=0;m<60;m+=step)mins.push(m);
    cols.appendChild(mk('小时',hours,state.hh,function(v){state.hh=v}));
    cols.appendChild(mk('分钟',mins,state.mm,function(v){state.mm=v}));
    return cols;
  }
  function renderTime(){
    panel.textContent='';
    panel.appendChild(el('p','qj-pick-title','设置时间'));
    panel.appendChild(timeCols(renderTime));
    panel.appendChild(actions(!(state.el&&state.el.required)));
  }
  function renderSelect(){
    panel.textContent='';
    var label=state.el.getAttribute('aria-label')||'选择';
    panel.appendChild(el('p','qj-pick-title',label));
    var list=el('div','qj-pick-list');
    Array.prototype.forEach.call(state.el.options,function(option){
      var row=btn('qj-pick-option',option.textContent||option.value,function(){
        if(state.el.multiple){option.selected=!option.selected;renderSelect()}
        else{state.result=function(){return option.value};close(true)}
      });
      row.setAttribute('aria-pressed',String(option.selected));
      row.disabled=option.disabled;
      list.appendChild(row);
    });
    panel.appendChild(list);
    if(state.el.multiple){
      var row=el('div','qj-pick-actions');
      row.appendChild(btn('','取消',function(){
        Array.prototype.forEach.call(state.el.options,function(o,i){o.selected=state.snapshot[i]});
        close(false);
      }));
      row.appendChild(btn('qj-pick-ok','确定',function(){state.result=function(){return state.el.value};state.el.dispatchEvent(new Event('input',{bubbles:true}));state.el.dispatchEvent(new Event('change',{bubbles:true}));state.el=null;close(false)}));
      panel.appendChild(row);
    }else{
      var cancel=el('div','qj-pick-actions');
      cancel.appendChild(btn('','取消',function(){close(false)}));
      panel.appendChild(cancel);
    }
  }
  function openPicker(target){
    ensure();
    if(state||target.disabled)return;
    var now=new Date(),value=target.value||'';
    state={el:target,y:now.getFullYear(),m:now.getMonth()+1,d:now.getDate(),hh:now.getHours(),mm:now.getMinutes(),result:function(){return value}};
    var match;
    if(target.tagName==='SELECT'){state.snapshot=Array.prototype.map.call(target.options,function(o){return o.selected});state.result=function(){return target.value};renderSelect()}
    else if(target.type==='month'){
      if(match=value.match(/^(\\d{4})-(\\d{2})$/)){state.y=+match[1];state.m=+match[2]}
      state.result=function(){return state.y+'-'+pad(state.m)};
      renderMonth();
    }else if(target.type==='date'||target.type==='week'){
      if(match=value.match(/^(\\d{4})-(\\d{2})-(\\d{2})/)){state.y=+match[1];state.m=+match[2];state.d=+match[3]}
      state.result=target.type==='week'?function(){
        var date=new Date(Date.UTC(state.y,state.m-1,state.d));
        var day=(date.getUTCDay()+6)%7;date.setUTCDate(date.getUTCDate()-day+3);
        var first=new Date(Date.UTC(date.getUTCFullYear(),0,4));
        var week=1+Math.round(((date-first)/86400000-3+((first.getUTCDay()+6)%7))/7);
        return date.getUTCFullYear()+'-W'+pad(week);
      }:function(){return state.y+'-'+pad(state.m)+'-'+pad(state.d)};
      renderCalendar(false);
    }else if(target.type==='time'){
      if(match=value.match(/^(\\d{2}):(\\d{2})/)){state.hh=+match[1];state.mm=+match[2]}
      state.result=function(){return pad(state.hh)+':'+pad(state.mm)};
      renderTime();
    }else if(target.type==='datetime-local'){
      if(match=value.match(/^(\\d{4})-(\\d{2})-(\\d{2})[T ](\\d{2}):(\\d{2})/)){state.y=+match[1];state.m=+match[2];state.d=+match[3];state.hh=+match[4];state.mm=+match[5]}
      state.result=function(){return state.y+'-'+pad(state.m)+'-'+pad(state.d)+'T'+pad(state.hh)+':'+pad(state.mm)};
      renderCalendar(true);
    }else{state=null;return}
    scrim.hidden=false;
  }
  function showDialog(kind,message,initial,onDone){
    ensure();
    dialogQueue.push({kind:kind,message:String(message==null?'':message),initial:initial,onDone:onDone});
    nextDialog();
  }
  function nextDialog(){
    if(dialogBusy||state||!dialogQueue.length)return;
    var item=dialogQueue.shift();dialogBusy=true;
    state={el:null,cancelValue:item.kind==='confirm'?false:item.kind==='prompt'?null:undefined,
      result:function(){return item.kind==='confirm'?true:item.kind==='prompt'?input.value:undefined},onDone:item.onDone};
    panel.textContent='';
    panel.appendChild(el('p','qj-pick-title',item.kind==='confirm'?'确认':item.kind==='prompt'?'输入':'提示'));
    panel.appendChild(el('p','qj-pick-msg',item.message));
    var input=null;
    if(item.kind==='prompt'){input=el('input','qj-pick-input');input.value=item.initial||'';panel.appendChild(input)}
    var row=el('div','qj-pick-actions');
    if(item.kind!=='alert')row.appendChild(btn('','取消',function(){close(false)}));
    row.appendChild(btn('qj-pick-ok',item.kind==='alert'?'知道了':'确定',function(){close(true)}));
    panel.appendChild(row);
    scrim.hidden=false;
    if(input)input.focus();
  }
  window.__qijianPicker={open:openPicker,dialog:showDialog};
  document.addEventListener('click',function(e){
    var target=e.target&&e.target.closest?e.target.closest('input,select'):null;
    if(!target||target.disabled)return;
    if(target.tagName==='SELECT'||TYPES[target.type]){e.preventDefault();e.stopPropagation();openPicker(target)}
  },true);
  document.addEventListener('keydown',function(e){
    var target=e.target;
    if(!target||target.disabled)return;
    if((target.tagName==='SELECT'||TYPES[target.type])&&['Enter',' ','ArrowDown'].indexOf(e.key)>=0){
      e.preventDefault();openPicker(target);
    }
  },true);
  if(window.HTMLInputElement)HTMLInputElement.prototype.showPicker=function(){openPicker(this)};
  window.alert=function(message){showDialog('alert',message)};
  // 同步 confirm 无法等自绘弹窗：安全起见先按取消返回，弹窗结果经
  // qijian.confirm（Promise）拿；绝不弹原生白框，也不自动确认。
  window.confirm=function(message){showDialog('confirm',message);return false};
  window.prompt=function(message,initial){showDialog('prompt',message,initial);return null};
})();
`
