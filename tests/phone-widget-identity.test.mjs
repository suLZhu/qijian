import test from 'node:test'
import assert from 'node:assert/strict'
import {changePhoneWidget,phoneLauncherIds} from '../src/phoneWidgetIdentity.mjs'
import {arrangePhoneLayout,phoneLayoutKey,importPhoneLayout,serializePhoneLayoutForStorage} from '../src/phoneGrid.mjs'
import {normalizeSandboxConfig} from '../src/sandboxWidget.mjs'
import {hasMeaningfulWidgetHtml,isGomokuTitle,widgetRenderKind} from '../src/phoneWidgets/gomoku.mjs'
import {widgetStorageKey} from '../src/widgetContext.mjs'
import {readFileSync} from 'node:fs'

const registry={
  memory:{sizes:['1×1']},
  // 与 registry.tsx 同口径（225 第23条）：有 html 内容永不因标题变棋盘。
  custom:{sizes:['2×2','4×2','4×4'],normalizeState:state=>{
    const hasHtml=hasMeaningfulWidgetHtml(state.config?.html,state.config?.js)
    if(!hasHtml&&(state.game==='gomoku'||isGomokuTitle(state.title)))
      return {title:state.title,...(state.emoji?{emoji:state.emoji}:{}),game:'gomoku',...(state.config===undefined?{}:{config:state.config})}
    try{return {title:state.title,...(state.emoji?{emoji:state.emoji}:{}),config:normalizeSandboxConfig(state.config)}}
    catch{return {title:state.title,...(state.emoji?{emoji:state.emoji}:{}),broken:true,...(state.config===undefined?{}:{config:state.config})}}
  }},
}
const stub=(id,title,opts={})=>({id,type:'custom',size:'2×2',hidden:false,x:0,y:0,
  state:{title,config:{html:'<p>一</p>',css:'p{color:black}',js:'qijian.get("score")',realtime:true},...opts.state},...opts.item})
const records=()=>arrangePhoneLayout([
  {id:'memory',type:'memory',size:'1×1',hidden:false,x:0,y:0,state:{}},
  stub('aa','便签',{item:{x:2,y:3}}),
  stub('bb','纸牌',{item:{x:0,y:17,size:'4×4'}}),
  stub('cc','隐形棋盘',{state:{game:'gomoku',config:undefined},item:{x:0,y:6,hidden:true}}),
],registry)
const order=['bb','builtin:memory','missing','aa','cc','bb']
const change=(items,request,config,game,makeId=()=>assert.fail('不该分配新编号'))=>changePhoneWidget(items,order,request,config,game,registry,makeId)

test('按编号原位更新并改名：位置、尺寸、隐显、嵌入编号、状态存储不变',()=>{
  const before=records()
  const key=widgetStorageKey('assistant-a','aa')
  const local=new Map([[key,'{"score":9}'],[widgetStorageKey('assistant-b','aa'),'{"score":65}']])
  const attachment={widgetId:'aa'}
  const {items,id}=change(before,{operation:'update',id:attachment.widgetId,title:'便签新版'},{css:'p{color:red}'})
  assert.equal(id,attachment.widgetId)
  assert.equal(widgetStorageKey('assistant-a',id),key)
  assert.equal(local.get(key),'{"score":9}')
  assert.deepEqual(items[1],{...before[1],state:{...before[1].state,title:'便签新版',config:{...before[1].state.config,css:'p{color:red}'}}})
  assert.equal(items[0],before[0])
  assert.equal(items[2],before[2])
  assert.equal(items[3],before[3])
  const storage=new Map([[phoneLayoutKey('assistant-a'),serializePhoneLayoutForStorage(items)],
    [phoneLayoutKey('assistant-b'),serializePhoneLayoutForStorage(before)]])
  assert.deepEqual(importPhoneLayout(storage.get(phoneLayoutKey('assistant-a')),[],registry),items)
  assert.deepEqual(importPhoneLayout(storage.get(phoneLayoutKey('assistant-b')),[],registry),before)
})

test('用桌面位置或唯一完全匹配名称更新；无效、越界和冲突目标拒绝写入',()=>{
  const items=records()
  assert.deepEqual(phoneLauncherIds(items,order),['bb','builtin:memory','aa','builtin:dream','builtin:album'])
  assert.deepEqual(phoneLauncherIds(items),['builtin:memory','builtin:dream','builtin:album','aa','bb'])
  assert.equal(change(items,{operation:'update',slot:1,title:'新纸牌'}).id,'bb')
  assert.equal(change(items,{operation:'update',name:'便签',title:'新便签'}).id,'aa')
  assert.equal(change(items,{title:'便签'}, {realtime:false}).items[1].state.config.realtime,undefined)
  assert.equal(change(items,{operation:'update',id:'cc',title:'新棋盘'}).items[3].hidden,true)
  assert.throws(()=>change(items,{operation:'update',id:'aa',slot:1}),/不同图标/)
  assert.throws(()=>change(items,{operation:'update',id:'aa',name:'纸牌'}),/不一致/)
  for(const slot of [0,2,9,-1,1.5,NaN])assert.throws(()=>change(items,{operation:'update',slot}),/位置/)
  assert.throws(()=>change(items,{operation:'update',id:'memory'}),/当前助手没有/)
  assert.throws(()=>change(items,{operation:'update',title:'签'}),/找不到同名图标/)
  assert.throws(()=>change(items,{operation:'update',id:'aa',title:'纸牌'}),/同名图标/)
  const ambiguous=[...items,stub('other','纸牌')]
  assert.throws(()=>change(ambiguous,{operation:'update',title:'纸牌'}),/多个同名/)
  assert.equal(change(ambiguous,{operation:'update',id:'bb',name:'纸牌'}).id,'bb')
  assert.deepEqual(items,records())
})

test('仅显式新建时才分配编号；旧调用、无 HTML、无效类型均不凭空新建',()=>{
  const before=records()
  assert.throws(()=>change(before,{title:'不存在'}, {html:'<b>新</b>'}),/明确指定新建/)
  assert.throws(()=>change(before,{operation:'create',title:'新建但没有 HTML'}),/需要内容/)
  assert.throws(()=>change(before,{operation:'create',title:'不匹配',id:'bb'},{html:'<b>新</b>'}),/不可指定/)
  assert.throws(()=>change(before,{operation:'create',title:' 便签 '},{html:'<b>新</b>'}),/同名图标/)
  // 225：带 html 的组件改名含「五子棋」不再变棋盘，也不报错。
  const renamed=change(before,{operation:'update',id:'aa',title:'五子棋账本'})
  assert.equal(renamed.items.find(row=>row.id==='aa').state.game,undefined)
  assert.ok(renamed.items.find(row=>row.id==='aa').state.config.html)
  assert.throws(()=>change(before,{operation:'update',id:'cc'},{js:'1'}),/不接受网页代码/)
  assert.throws(()=>change(before,{operation:'update',id:'aa'},{html:' '}),/缺少微件 HTML/)
  const {id,items}=change(before,{operation:'create',title:'新便签'},{html:'<b>新</b>'},undefined,()=> 'new')
  assert.equal(id,'new')
  assert.deepEqual(items.slice(0,-1),before)
  assert.equal(items.at(-1).state.config.html,'<b>新</b>')
})

test('满桌仍允许更新；设置坏了不能覆盖旧内容',()=>{
  const full=arrangePhoneLayout(Array.from({length:48},(_,i)=>stub('widget-'+i,'便签 '+i)),registry)
  assert.equal(change(full,{operation:'update',id:'widget-47'},{html:'<i>更新</i>'}).items.length,48)
  assert.throws(()=>change(full,{operation:'create',title:'额外'},{html:'<i>额外</i>'},undefined,()=> 'new'),/48/)
  const before=serializePhoneLayoutForStorage(full)
  assert.throws(()=>change(full,{operation:'update',id:'widget-47'},{html:'a'.repeat(8001)}),/格式或长度/)
  assert.equal(serializePhoneLayoutForStorage(full),before)
})

test('219 图标可选：无图标创建成功，emoji 自选保留，报错说清',()=>{
  const before=arrangePhoneLayout([stub('aa','签')],registry)
  const noIcon=change(before,{operation:'create',title:'无图标组件'},{html:'<b>x</b>'},undefined,()=>'n1')
  assert.equal(noIcon.items.at(-1).state.title,'无图标组件')
  assert.equal(noIcon.items.at(-1).state.emoji,undefined)
  const withEmoji=change(before,{operation:'create',title:'有图标',emoji:'🌙'},{html:'<b>x</b>'},undefined,()=>'n2')
  assert.equal(withEmoji.items.at(-1).state.emoji,'🌙')
  assert.throws(()=>change(before,{operation:'create'},{html:'<b>x</b>'}),/图标可选/)
  assert.throws(()=>change(before,{operation:'create',title:'只有名字'}),/图标可选/)
})

test('219 添加组件无确认直接生成',()=>{
  const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
  assert.equal(app.includes("confirmDialog({title:'新建小手机组件'"),false)
  assert.doesNotMatch(app,/用户取消了新建/)
  const before=arrangePhoneLayout([stub('aa','签')],registry)
  const {items}=change(before,{operation:'create',title:'自动组件'},{html:'<b>x</b>'},undefined,()=>'auto1')
  assert.equal(items.at(-1).state.title,'自动组件')
})

test('224 create 空定位占位放行：空 id/name + slot:1 建五子棋成功',()=>{
  const before=records()
  const {id,items}=change(before,{operation:'create',id:'',name:'',slot:1,title:'五子棋'},undefined,'gomoku',()=>'gomoku-new')
  assert.equal(id,'gomoku-new')
  assert.equal(items.at(-1).state.game,'gomoku')
  const html=change(before,{operation:'create',id:'  ',name:'',slot:3,title:'占位组件'},{html:'<b>x</b>'},undefined,()=>'n3')
  assert.equal(html.items.at(-1).state.title,'占位组件')
  // 非空 id 仍拦（防把更新误写成新建），更新定位照常
  assert.throws(()=>change(before,{operation:'create',id:'bb',title:'误新建'},{html:'<b>x</b>'}),/不可指定/)
  assert.equal(change(before,{operation:'update',slot:1,title:'新纸牌'}).id,'bb')
})

test('225 第23条：账本（标题含五子棋、带 html）与五子棋各开各的，往返不串',()=>{
  const ledger={id:'ledger',type:'custom',size:'2×2',hidden:false,x:0,y:0,
    state:{title:'五子棋战绩账本',config:{html:'<p>账本内容</p>',css:'',js:''}}}
  const board={id:'board',type:'custom',size:'2×2',hidden:false,x:2,y:0,
    state:{title:'五子棋',game:'gomoku'}}
  const items=arrangePhoneLayout([ledger,board],registry)
  const byId=id=>items.find(row=>row.id===id)
  assert.equal(byId('ledger').state.game,undefined)
  assert.equal(byId('ledger').state.config.html,'<p>账本内容</p>')
  assert.equal(byId('board').state.game,'gomoku')
  // 存量已串：state 带 game 但 config.html 还在 -> 读回恢复账本
  const crossed={...ledger,state:{...ledger.state,game:'gomoku'}}
  const restored=arrangePhoneLayout([crossed,board],registry)
  assert.equal(restored.find(row=>row.id==='ledger').state.game,undefined)
  assert.equal(restored.find(row=>row.id==='ledger').state.config.html,'<p>账本内容</p>')
  // 序列化往返后仍各开各的
  const round=importPhoneLayout(serializePhoneLayoutForStorage(items),[],registry)
  assert.equal(round.find(row=>row.id==='ledger').state.config.html,'<p>账本内容</p>')
  assert.equal(round.find(row=>row.id==='board').state.game,'gomoku')
})

test('先棋后账本不串台：误带 game 的账本按内容建，交替/第三个/重启各开各的',()=>{
  const ledgerHtml='<form><label>金额<input name="amount"></label><button>记一笔</button><ul><li>奶茶 12</li></ul></form>'
  let n=0;const makeId=()=>'w'+(++n)
  let items=arrangePhoneLayout([{id:'memory',type:'memory',size:'1×1',hidden:false,x:0,y:0,state:{}}],registry)
  // 1) 先建五子棋
  let r=changePhoneWidget(items,[],{operation:'create',title:'五子棋'},undefined,'gomoku',registry,makeId)
  items=r.items;const gomokuId=r.id
  // 2) 再建账本，模型误带 game=gomoku（存量形态）：内容必须赢
  r=changePhoneWidget(items,[],{operation:'create',title:'奶油森林绿复古小账本'},{html:ledgerHtml},'gomoku',registry,makeId)
  items=r.items;const ledgerId=r.id
  assert.notEqual(ledgerId,gomokuId)
  const byId=id=>items.find(row=>row.id===id)
  assert.equal(widgetRenderKind(byId(gomokuId).state),'gomoku')
  assert.equal(widgetRenderKind(byId(ledgerId).state),'custom')
  assert.equal(byId(ledgerId).state.config.html,ledgerHtml)
  assert.equal(byId(ledgerId).state.game,undefined)
  // 3) 第三个独立组件
  r=changePhoneWidget(items,[],{operation:'create',title:'心情打卡'},{html:'<button>打卡</button><p>今天也要好好生活呀，慢慢来。</p>'},undefined,registry,makeId)
  items=r.items;const thirdId=r.id
  // 4) 任意顺序交替打开（渲染分派）不串
  for(const [id,kind] of [[ledgerId,'custom'],[gomokuId,'gomoku'],[thirdId,'custom'],[ledgerId,'custom'],[gomokuId,'gomoku']])
    assert.equal(widgetRenderKind(byId(id).state),kind,id)
  // 5) 重启：序列化再导入，ID/HTML/分派不变
  const restored=importPhoneLayout(serializePhoneLayoutForStorage(items),[],registry)
  const restoredById=id=>restored.find(row=>row.id===id)
  assert.equal(widgetRenderKind(restoredById(gomokuId).state),'gomoku')
  assert.equal(widgetRenderKind(restoredById(ledgerId).state),'custom')
  assert.equal(restoredById(ledgerId).state.config.html,ledgerHtml)
  assert.equal(widgetRenderKind(restoredById(thirdId).state),'custom')
})

test('存量串台恢复：带 game 标记的账本按内容渲染，更新 HTML 原位恢复不删存档',()=>{
  const ledgerHtml='<table><tr><td>奶茶</td><td>12</td></tr></table><button>记一笔</button>'
  // 存量形态 A：state 同时带 game 与账本 config
  const stockA={title:'奶油森林绿复古小账本',game:'gomoku',config:{html:ledgerHtml}}
  assert.equal(widgetRenderKind(stockA),'custom')
  const items=arrangePhoneLayout([
    {id:'memory',type:'memory',size:'1×1',hidden:false,x:0,y:0,state:{}},
    {id:'ledger-stock',type:'custom',size:'2×2',hidden:false,x:0,y:0,state:stockA},
    {id:'board-stock',type:'custom',size:'2×2',hidden:false,x:0,y:0,state:{title:'五子棋',game:'gomoku',config:{html:'黑棋 / 新开局'}}},
  ],registry)
  const byId=(list,id)=>list.find(row=>row.id===id)
  assert.equal(widgetRenderKind(byId(items,'ledger-stock').state),'custom')
  assert.equal(widgetRenderKind(byId(items,'board-stock').state),'gomoku')
  // 存量形态 B：game 标记把 HTML 吞了，只剩标题；助手重新发 HTML 更新即原位恢复
  const swallowed=arrangePhoneLayout([
    {id:'memory',type:'memory',size:'1×1',hidden:false,x:0,y:0,state:{}},
    {id:'ledger-stock',type:'custom',size:'2×2',hidden:false,x:0,y:0,state:{title:'奶油森林绿复古小账本',game:'gomoku'}},
  ],registry)
  const key=widgetStorageKey('assistant-a','ledger-stock')
  const r=changePhoneWidget(swallowed,[],{operation:'update',id:'ledger-stock'},{html:ledgerHtml},'gomoku',registry)
  assert.equal(r.id,'ledger-stock')
  assert.equal(widgetStorageKey('assistant-a',r.id),key)
  assert.equal(widgetRenderKind(byId(r.items,'ledger-stock').state),'custom')
  assert.equal(byId(r.items,'ledger-stock').state.config.html,ledgerHtml)
  assert.equal(byId(r.items,'ledger-stock').state.game,undefined)
  // 36：HTML 被吞的存量账本判 broken 显示恢复页，绝不渲染棋盘；
  // 真棋盘（标题命中/无标题）仍是 gomoku，带内容账本仍 custom
  assert.equal(widgetRenderKind({title:'奶油森林绿复古小账本',game:'gomoku'}),'broken')
  assert.equal(widgetRenderKind({title:'阿懒的小账本',game:'gomoku',config:{html:'黑棋 / 新开局'}}),'broken')
  assert.equal(widgetRenderKind({title:'五子棋',game:'gomoku'}),'gomoku')
  assert.equal(widgetRenderKind({title:'窗边棋局',game:'gomoku'}),'gomoku')
  assert.equal(widgetRenderKind({game:'gomoku'}),'gomoku')
  const brokenStock=arrangePhoneLayout([
    {id:'memory',type:'memory',size:'1×1',hidden:false,x:0,y:0,state:{}},
    {id:'ledger-broken',type:'custom',size:'2×2',hidden:false,x:0,y:0,state:{title:'阿懒的小账本',game:'gomoku'}},
  ],registry)
  assert.equal(widgetRenderKind(byId(brokenStock,'ledger-broken').state),'broken')
  const repaired=changePhoneWidget(brokenStock,[],{operation:'update',id:'ledger-broken'},{html:ledgerHtml},undefined,registry)
  assert.equal(widgetRenderKind(byId(repaired.items,'ledger-broken').state),'custom')
  assert.equal(byId(repaired.items,'ledger-broken').state.game,undefined)
  // 占位 HTML 更新棋盘仍被拦，不误转
  assert.throws(()=>changePhoneWidget(items,[],{operation:'update',id:'board-stock'},{html:'黑棋'},undefined,registry),/不接受网页代码/)
})
