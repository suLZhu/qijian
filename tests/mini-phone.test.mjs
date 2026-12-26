import {test} from 'node:test'
import assert from 'node:assert/strict'
import {applyMiniPhoneOperation,contrastText,ensureAppItems,enterSpace,MINI_PHONE_KEY,normalizeMiniPhone,spaceForAssistant} from '../src/miniPhone.mjs'
import {categoryOfLocalKey} from '../src/backupPlan.mjs'
import {collectBackupLocal,localKeysForRestore,makeBackupEnvelope} from '../src/backups.mjs'

const people=[{id:'yan'},{id:'shuo'}]
test('three spaces bind by stable assistant id, tabs carry no names',()=>{
 const state=normalizeMiniPhone(null,people)
 assert.equal(state.activeSpaceId,'public')
 assert.deepEqual(Object.values(state.spaces).map(s=>s.tabLabel),['○','01','02'])
 assert.equal(spaceForAssistant(state,'yan').id,'space_1')
 assert.equal(spaceForAssistant(state,'shuo').id,'space_2')
 // 助手顺序变化时已存绑定不串房
 const reordered=normalizeMiniPhone(JSON.stringify(state),[people[1],people[0]])
 assert.equal(spaceForAssistant(reordered,'yan').id,'space_1')
 assert.equal(spaceForAssistant(reordered,'shuo').id,'space_2')
})
test('assistant edits only own room; unread dot set then cleared on enter',()=>{
 let state=normalizeMiniPhone(null,people)
 const widgets=[{id:'gomoku',title:'五子棋'}]
 let out=applyMiniPhoneOperation(state,'yan',{operation:'set_wallpaper',themeBgColor:'#223044',wallpaperText:'夜航'}, {widgets})
 state=out.state
 assert.equal(state.spaces.space_1.themeBgColor,'#223044')
 assert.equal(state.spaces.space_1.hasUnreadUpdate,true)
 assert.ok(state.spaces.space_1.lastUpdatedAt)
 assert.equal(state.spaces.space_2.hasUnreadUpdate,false)
 out=applyMiniPhoneOperation(state,'yan',{operation:'create_folder',title:'小游戏'}, {widgets})
 state=out.state
 const folderId=out.result.id
 out=applyMiniPhoneOperation(state,'yan',{operation:'move_item',refId:'gomoku',folderId}, {widgets})
 state=out.state
 assert.equal(state.spaces.space_1.items.find(i=>i.type==='folder').props.children[0].props.refId,'gomoku')
 out=applyMiniPhoneOperation(state,'yan',{operation:'add_note',title:'便签',text:'今天也要好好吃饭'}, {widgets})
 state=out.state
 // 改另一位 / 公共空间一律拒绝
 assert.throws(()=>applyMiniPhoneOperation(state,'yan',{operation:'set_wallpaper',spaceId:'space_2',themeBgColor:'#000000'}),/只能改自己/)
 assert.throws(()=>applyMiniPhoneOperation(state,'shuo',{operation:'remove_item',id:folderId}),/没有这个/)
 // 删文件夹不删子项
 out=applyMiniPhoneOperation(state,'yan',{operation:'remove_item',id:folderId}, {widgets})
 state=out.state
 assert.ok(state.spaces.space_1.items.some(i=>i.type==='widget'&&i.props.refId==='gomoku'))
 // 他进空间消除微光并记住停留空间
 state=enterSpace(state,'space_1')
 assert.equal(state.activeSpaceId,'space_1')
 assert.equal(state.spaces.space_1.hasUnreadUpdate,false)
})
test('contrast text flips with background lightness',()=>{
 assert.equal(contrastText('#f4ecdd'),'#4a4238')
 assert.equal(contrastText('#223044'),'#f7f2e7')
})
test('mini phone state rides full backup and settings category',()=>{
 const storage={length:1,key:()=>MINI_PHONE_KEY,getItem:k=>k===MINI_PHONE_KEY?'{"version":1}':null}
 assert.equal(collectBackupLocal(storage,'full')[MINI_PHONE_KEY],'{"version":1}')
 const payload=makeBackupEnvelope('full',{[MINI_PHONE_KEY]:'{"version":1}'})
 assert.equal(localKeysForRestore(payload,'full')[MINI_PHONE_KEY],'{"version":1}')
 assert.equal(categoryOfLocalKey(MINI_PHONE_KEY),'settings')
})

test('private rooms start completely empty, no default icons',()=>{
 const state=normalizeMiniPhone(null,people)
 assert.deepEqual(state.spaces.space_1.items,[])
 assert.deepEqual(state.spaces.space_2.items,[])
 assert.equal(state.version,2)
})
test('wallpaper color gradient image modes drive tab colour',()=>{
 let state=normalizeMiniPhone(null,people)
 let out=applyMiniPhoneOperation(state,'yan',{operation:'set_wallpaper',wallpaper:{mode:'gradient',gradient:{from:'#223044',to:'#7a4a5a',angle:120},text:'夜航'}})
 state=out.state
 assert.equal(state.spaces.space_1.wallpaper.mode,'gradient')
 assert.equal(state.spaces.space_1.themeBgColor,'#223044')
 assert.equal(state.spaces.space_1.wallpaperText,'夜航')
 out=applyMiniPhoneOperation(state,'yan',{operation:'set_wallpaper',wallpaper:{mode:'image',image:'https://example.com/a.jpg',themeBgColor:'#334455'}})
 state=out.state
 assert.equal(state.spaces.space_1.themeBgColor,'#334455')
 assert.throws(()=>applyMiniPhoneOperation(state,'yan',{operation:'set_wallpaper',wallpaper:{mode:'image',image:'javascript:alert(1)'}}),/图片壁纸/)
})
test('upsert all block types, reorder, folder children',()=>{
 let state=normalizeMiniPhone(null,people)
 const up=(item,extra={})=>{const out=applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item,...extra});state=out.state;return out.result.id}
 const iconId=up({type:'icon',size:'1x1',props:{label:'通话',emoji:'📞',action:{kind:'builtin',target:'phone-call'}}})
 up({type:'note',size:'2x2',props:{title:'便签',text:'好好吃饭',paper:'sticky'}})
 up({type:'photo',size:'2x2',props:{image:'https://example.com/p.jpg',caption:'那天'}})
 up({type:'widget',size:'4x1',props:{variant:'countdown',title:'见面',targetDate:'2027-01-01'}})
 const folderId=up({type:'folder',size:'1x1',props:{label:'小角落',emoji:'🗂',children:[{id:'c1',type:'note',size:'2x1',props:{text:'藏起来的'}}]}})
 assert.equal(state.spaces.space_1.items.length,5)
 assert.equal(state.spaces.space_1.items.find(i=>i.id===folderId).props.children[0].props.text,'藏起来的')
 // 更新同一 id 不新增；非法动作拒绝而非假成功。
 assert.throws(()=>up({id:iconId,type:'icon',size:'1x1',props:{label:'打给他',emoji:'📞',action:{kind:'url',target:'javascript:x'}}}),/不支持的图标路线/)
 up({id:iconId,type:'icon',size:'1x1',props:{label:'打给他',emoji:'📞',action:{kind:'builtin',target:'phone-call'}}})
 assert.equal(state.spaces.space_1.items.length,5)
 assert.equal(state.spaces.space_1.items[0].props.action.kind,'builtin')
 const ids=state.spaces.space_1.items.map(i=>i.id).reverse()
 state=applyMiniPhoneOperation(state,'yan',{operation:'reorder_items',ids}).state
 assert.deepEqual(state.spaces.space_1.items.map(i=>i.id),ids)
 assert.equal(state.spaces.space_2.items.length,0)
})
test('legacy v1 desktop migrates without loss',()=>{
 const legacy={version:1,activeSpaceId:'space_1',spaces:{
  public:{id:'public',items:[]},
  space_1:{id:'space_1',assistantId:'yan',themeBgColor:'#223044',wallpaperText:'夜航',note:'桌边话',items:[
   {id:'f1',kind:'folder',title:'小游戏',icon:'🎮',size:'m',folderId:null},
   {id:'w1',kind:'widget',refId:'gomoku',title:'五子棋',size:'m',folderId:'f1'},
   {id:'n1',kind:'note',title:'便签',text:'今天也要好好吃饭',size:'l',folderId:null},
  ]},
  space_2:{id:'space_2',assistantId:'shuo',items:[]}}}
 const state=normalizeMiniPhone(JSON.stringify(legacy),people)
 const room=state.spaces.space_1
 assert.equal(room.wallpaper.mode,'color')
 assert.equal(room.wallpaper.color,'#223044')
 assert.equal(room.wallpaper.text,'夜航')
 assert.equal(room.items.length,2)
 assert.equal(room.items[0].type,'folder')
 assert.equal(room.items[0].props.children[0].props.refId,'gomoku')
 assert.equal(room.items[1].size,'2x2')
})
test('existing custom apps migrate into items once',()=>{
 const state=normalizeMiniPhone(null,people)
 assert.equal(ensureAppItems(state,'yan',[{id:'gomoku',title:'五子棋'}]),true)
 assert.equal(state.spaces.space_1.items[0].props.refId,'gomoku')
 assert.equal(ensureAppItems(state,'yan',[{id:'gomoku',title:'五子棋'}]),false)
 assert.equal(state.spaces.space_1.items.length,1)
})

test('219 无图标积木自动生成占位，widget app 无 refId 降级生成',()=>{
 const state=normalizeMiniPhone(null,people)
 const up=item=>applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item})
 let r=up({type:'icon',props:{label:'日记'}})
 assert.equal(r.result.ok,true)
 r=up({type:'widget',props:{variant:'app',title:'我的小组件',text:'先生成'}})
 assert.equal(r.result.ok,true)
 const items=r.state.spaces.space_1.items
 // state 未回写时 items 只有第二项；图标占位在第一项结果里验
 assert.equal(items.at(-1).props.variant,'status')
 assert.equal(items.at(-1).props.emoji,'🧩')
 const iconState=applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item:{type:'icon',props:{label:'日记'}}}).state
 assert.equal(iconState.spaces.space_1.items[0].props.emoji,'日')
 const emojiState=applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item:{type:'widget',props:{title:'月亮',emoji:'🌙'}}}).state
 assert.equal(emojiState.spaces.space_1.items[0].props.emoji,'🌙')
 assert.throws(()=>applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item:{type:'photo',props:{caption:'无图'}}}),/photo 需要 image/)
})


test('回读保住旧版多级文件夹，新建再套文件夹明确拒绝而非静默丢便签',()=>{
 const note={id:'note',type:'note',props:{text:'保住我'}}
 const folder=(id,children)=>({id,type:'folder',props:{children}})
 const old=normalizeMiniPhone(null,people)
 old.spaces.space_1.items=[folder('a',[folder('b',[folder('c',[note])])])]
 const read=normalizeMiniPhone(JSON.stringify(old),people)
 assert.equal(read.spaces.space_1.items[0].props.children[0].props.children[0].props.children[0].props.text,'保住我')
 const fresh=applyMiniPhoneOperation(normalizeMiniPhone(null,people),'yan',{operation:'upsert_item',item:folder('a',[])}).state
 assert.throws(()=>applyMiniPhoneOperation(fresh,'yan',{operation:'upsert_item',folderId:'a',item:folder('b',[folder('c',[note])])}),/文件夹/)
 assert.equal(fresh.spaces.space_1.items[0].props.children.length,0)
 assert.throws(()=>applyMiniPhoneOperation(fresh,'yan',{operation:'upsert_item',item:folder('x',[{...note},{...note}])}),/编号重复/)
})
test('同一应用的 icon.action 是已有入口，迁移不会再挂重复项；移回顶层真恢复',()=>{
 const widgets=[{id:'w1',title:'真正的标题',emoji:'🧩'}]
 const alias={id:'alias',type:'icon',props:{label:'我的专属图标',action:{kind:'app',target:'w1'}}}
 let state=applyMiniPhoneOperation(normalizeMiniPhone(null,people),'yan',{operation:'upsert_item',item:alias},{widgets}).state
 ensureAppItems(state,'yan',widgets)
 assert.equal(state.spaces.space_1.items.length,1)
 assert.equal(state.spaces.space_1.items[0].props.label,'我的专属图标')
 assert.throws(()=>applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item:{id:'duplicate',type:'widget',props:{variant:'app',refId:'w1'}}},{widgets}),/已有图标/)
 state.spaces.space_1.items.push({id:'app-w1',type:'widget',size:'1x1',props:{variant:'app',refId:'w1',title:'自动重复'}})
 state=normalizeMiniPhone(JSON.stringify(state),people)
 assert.deepEqual(state.spaces.space_1.items.map(row=>row.id),['alias'])
 state=applyMiniPhoneOperation(state,'yan',{operation:'remove_item',id:'alias'},{widgets}).state
 const moved=applyMiniPhoneOperation(state,'yan',{operation:'move_item',refId:'w1',folderId:null},{widgets})
 assert.equal(moved.changed,true)
 assert.equal(moved.state.spaces.space_1.items[0].props.title,'真正的标题')
 assert.equal(normalizeMiniPhone(JSON.stringify(moved.state),people).spaces.space_1.items[0].props.refId,'w1')
 assert.throws(()=>applyMiniPhoneOperation(state,'yan',{operation:'upsert_item',item:{type:'icon',props:{action:{kind:'builtin',target:'bogus'}}}},{widgets}),/不支持的图标路线/)
})
