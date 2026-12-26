// 小手机 B路：助手改桌面工具逻辑修复（2026-12-26，假数据模拟）。
// ① upsert 部分更新不丢内容 ② 已有积木进出文件夹真挪不假成功
// ③ 自定义应用真删不长回来 ④ 图片图标+手动图标不被同步覆盖
// ⑤ imageRef 相册/聊天图解析（工具层注入 resolver）+能力清单如实
import test from 'node:test'
import assert from 'node:assert/strict'
import {applyMiniPhoneOperation,ensureAppItems,normalizeMiniPhone,removeAppEntrances,resolveImageRefsInArgs} from '../src/miniPhone.mjs'
import {changePhoneWidget} from '../src/phoneWidgetIdentity.mjs'
import {buildCapabilities} from '../src/capabilities.mjs'
import {readFileSync} from 'node:fs'

const people=[{id:'yan'},{id:'shuo'}]
const room=state=>state.spaces.space_1
const op=(state,args,widgets=[])=>applyMiniPhoneOperation(state,'yan',args,{widgets})

test('① 改大小只传大小：便签内容/标题/纸样全保留',()=>{
 let state=normalizeMiniPhone(null,people)
 let out=op(state,{operation:'upsert_item',item:{id:'n1',type:'note',size:'2x2',props:{title:'便签',text:'今天也要好好吃饭',emoji:'🌙',paper:'sticky',bg:'#f7e8c9'}}})
 state=out.state
 out=op(state,{operation:'upsert_item',item:{id:'n1',size:'4x1'}})
 const note=room(out.state).items[0]
 assert.equal(note.size,'4x1')
 assert.equal(note.type,'note')
 assert.deepEqual(
  {title:note.props.title,text:note.props.text,emoji:note.props.emoji,paper:note.props.paper,bg:note.props.bg},
  {title:'便签',text:'今天也要好好吃饭',emoji:'🌙',paper:'sticky',bg:'#f7e8c9'})
 // 只改文字不动大小/标题；clear 明说才清空
 out=op(out.state,{operation:'upsert_item',item:{id:'n1',props:{text:'改一句'}}})
 assert.equal(room(out.state).items[0].props.title,'便签')
 assert.equal(room(out.state).items[0].props.text,'改一句')
 assert.equal(room(out.state).items[0].size,'4x1')
 out=op(out.state,{operation:'upsert_item',item:{id:'n1',clear:['text']}})
 assert.equal(room(out.state).items[0].props.text,'')
 assert.equal(room(out.state).items[0].props.title,'便签')
 // photo 只改说明不丢图；icon 只改名字不丢动作/图标
 state=op(normalizeMiniPhone(null,people),{operation:'upsert_item',item:{id:'p1',type:'photo',size:'2x2',props:{image:'https://example.com/p.jpg',caption:'那天'}}}).state
 state=op(state,{operation:'upsert_item',item:{id:'p1',props:{caption:'改说明'}}}).state
 assert.equal(room(state).items[0].props.image,'https://example.com/p.jpg')
 assert.equal(room(state).items[0].props.caption,'改说明')
 state=op(state,{operation:'upsert_item',item:{id:'i1',type:'icon',props:{label:'通话',emoji:'📞',action:{kind:'builtin',target:'phone-call'}}}}).state
 state=op(state,{operation:'upsert_item',item:{id:'i1',props:{label:'打给他'}}}).state
 const icon=room(state).items.find(i=>i.id==='i1')
 assert.equal(icon.props.emoji,'📞')
 assert.deepEqual(icon.props.action,{kind:'builtin',target:'phone-call'})
 // 文件夹 children 子项部分合并：只传子项大小不丢子项内容
 state=op(state,{operation:'upsert_item',item:{id:'f1',type:'folder',props:{label:'角落',children:[{id:'c1',type:'note',size:'2x1',props:{text:'藏起来的'}}]}}}).state
 state=op(state,{operation:'upsert_item',item:{id:'f1',props:{children:[{id:'c1',size:'1x1'}]}}}).state
 const child=room(state).items.find(i=>i.id==='f1').props.children[0]
 assert.equal(child.size,'1x1')
 assert.equal(child.props.text,'藏起来的')
})

test('② 已有积木进出文件夹真挪；目标不存在真报错不假成功',()=>{
 let state=normalizeMiniPhone(null,people)
 state=op(state,{operation:'upsert_item',item:{id:'f1',type:'folder',props:{label:'小游戏'}}}).state
 state=op(state,{operation:'upsert_item',item:{id:'n1',type:'note',props:{text:'便签'}}}).state
 // upsert 带 folderId：已有积木真挪进文件夹（旧行为静默不挪）
 let out=op(state,{operation:'upsert_item',folderId:'f1',item:{id:'n1',size:'2x1'}})
 state=out.state
 assert.match(out.result.message,/收进文件夹/)
 assert.equal(room(state).items.length,1)
 assert.equal(room(state).items[0].props.children[0].id,'n1')
 assert.equal(room(state).items[0].props.children[0].props.text,'便签')
 // upsert folderId=top：真挪回顶层
 out=op(state,{operation:'upsert_item',folderId:'top',item:{id:'n1'}})
 state=out.state
 assert.match(out.result.message,/移回桌面顶层/)
 assert.deepEqual(room(state).items.map(i=>i.id).sort(),['f1','n1'])
 // move_item 正规入口：进、出都真挪
 out=op(state,{operation:'move_item',id:'n1',folderId:'f1'});state=out.state
 assert.equal(room(state).items[0].props.children[0].id,'n1')
 out=op(state,{operation:'move_item',id:'n1',folderId:'top'});state=out.state
 assert.deepEqual(room(state).items.map(i=>i.id).sort(),['f1','n1'])
 // 假成功防线：目标文件夹不存在/没给 folderId/积木不存在/文件夹套娃全报错且不改动
 const before=JSON.stringify(room(state).items)
 assert.throws(()=>op(state,{operation:'upsert_item',folderId:'nope',item:{id:'n1'}}),/目标文件夹不存在/)
 assert.throws(()=>op(state,{operation:'move_item',id:'n1',folderId:'nope'}),/目标文件夹不存在/)
 assert.throws(()=>op(state,{operation:'move_item',id:'n1'}),/需要 folderId/)
 assert.throws(()=>op(state,{operation:'move_item',id:'ghost',folderId:'f1'}),/没有这个/)
 assert.throws(()=>op(state,{operation:'move_item',id:'f1',folderId:'f1'}),/套进文件夹/)
 assert.throws(()=>op(state,{operation:'reorder_items',ids:['n1','ghost']}),/不在桌面顶层/)
 assert.equal(JSON.stringify(room(state).items),before)
})

const registry={custom:{sizes:['2×2','4×2','4×4'],normalizeState:state=>({
 title:String(state.title||'自定义微件').slice(0,40),
 ...(state.emoji?{emoji:state.emoji}:{}),...(state.image?{image:state.image}:{}),
 ...(state.game==='gomoku'?{game:'gomoku'}:{config:state.config||{html:'<p>x</p>'}}),
})}}
const stub=(id,title,state={})=>({id,type:'custom',size:'2×2',hidden:false,x:0,y:0,state:{title,config:{html:'<p>x</p>'},...state}})

test('③ 删应用本体真删：入口摘净、ensure 不长回来、另一位同 id 不受影响',()=>{
 const items=[stub('aa','账本'),stub('bb','纸牌')]
 const deleted=changePhoneWidget(items,{operation:'delete',id:'aa'},undefined,undefined,registry)
 assert.equal(deleted.deleted,true)
 assert.equal(deleted.title,'账本')
 assert.deepEqual(deleted.items.map(i=>i.id),['bb'])
 // 找不到/同名多件真报错，不假成功
 assert.throws(()=>changePhoneWidget(deleted.items,{operation:'delete',id:'aa'},undefined,undefined,registry),/没有此编号/)
 const dup=[stub('a1','同名'),stub('a2','同名')]
 assert.throws(()=>changePhoneWidget(dup,{operation:'delete',name:'同名'},undefined,undefined,registry),/多个同名/)
 assert.throws(()=>changePhoneWidget(items,{operation:'delete',id:'aa'},{html:'<p>y</p>'},undefined,registry),/不需要/)
 // 房间入口：顶层 widget + 文件夹内 icon 两种入口全摘，别的积木不动
 let state=normalizeMiniPhone(null,people)
 const widgets=[{id:'aa',title:'账本',emoji:'🧾'},{id:'bb',title:'纸牌'}]
 ensureAppItems(state,'yan',widgets)
 state=op(state,{operation:'upsert_item',item:{id:'f1',type:'folder',props:{label:'角落',children:[{id:'n1',type:'note',props:{text:'留着'}}]}}},widgets).state
 // 手动把 bb 入口挪进文件夹，再删 bb：文件夹内入口也要摘
 state=op(state,{operation:'move_item',refId:'bb',folderId:'f1'},widgets).state
 assert.equal(removeAppEntrances(state,'yan','bb'),1)
 assert.equal(removeAppEntrances(state,'yan','aa'),1)
 assert.deepEqual(room(state).items.map(i=>i.id),['f1'])
 assert.deepEqual(room(state).items[0].props.children.map(i=>i.id),['n1'])
 // 本体已删后 ensureAppItems 只按现存本体挂：入口不长回来
 ensureAppItems(state,'yan',[])
 assert.deepEqual(room(state).items.map(i=>i.id),['f1'])
 // 隔离：删 yan 的入口不动 shuo 房间同 refId 入口
 let both=normalizeMiniPhone(null,people)
 ensureAppItems(both,'yan',[{id:'aa',title:'账本'}])
 ensureAppItems(both,'shuo',[{id:'aa',title:'账本'}])
 removeAppEntrances(both,'yan','aa')
 assert.equal(both.spaces.space_1.items.length,0)
 assert.equal(both.spaces.space_2.items.length,1)
})

test('④ 自定义应用图片图标；手动换的入口图标更新应用时不被覆盖',()=>{
 // 本体 state 存图片图标，update 换图/换回 emoji 互斥最新为准
 let items=[stub('aa','账本',{emoji:'🧾'})]
 let out=changePhoneWidget(items,{operation:'update',id:'aa',image:'data:image/png;base64,AAA'},undefined,undefined,registry)
 assert.equal(out.items[0].state.image,'data:image/png;base64,AAA')
 assert.equal(out.items[0].state.emoji,'🧾')
 out=changePhoneWidget(out.items,{operation:'update',id:'aa',emoji:'📒'},undefined,undefined,registry)
 assert.equal(out.items[0].state.emoji,'📒')
 assert.equal(out.items[0].state.image,undefined)
 assert.throws(()=>changePhoneWidget(items,{operation:'update',id:'aa',image:'javascript:x'},undefined,undefined,registry),/图片图标/)
 // 入口带图片图标渲染数据；手动换图后同步不覆盖，明确换图标才覆盖
 let state=normalizeMiniPhone(null,people)
 ensureAppItems(state,'yan',[{id:'aa',title:'账本',emoji:'🧾',image:'https://example.com/a.png'}])
 let entrance=room(state).items[0]
 assert.equal(entrance.props.image,'https://example.com/a.png')
 // 手动换成自己的图（upsert 部分更新，只传 image）
 const widgets=[{id:'aa',title:'账本',emoji:'🧾',image:'https://example.com/a.png'}]
 state=op(state,{operation:'upsert_item',item:{id:entrance.id,props:{image:'data:image/png;base64,BBB'}}},widgets).state
 entrance=room(state).items[0]
 assert.equal(entrance.props.image,'data:image/png;base64,BBB')
 assert.equal(entrance.props.iconCustom,true)
 assert.equal(entrance.props.title,'账本')
 // 应用更新同步（标题变、图标变）不覆盖手动图标，但标题照常同步
 ensureAppItems(state,'yan',[{id:'aa',title:'新账本',emoji:'📒',image:'https://example.com/new.png'}])
 entrance=room(state).items[0]
 assert.equal(entrance.props.title,'新账本')
 assert.equal(entrance.props.image,'data:image/png;base64,BBB')
 assert.equal(entrance.props.emoji,'🧾')
 // 本次挂载明确传新图标（iconExplicit）以新图标为准并解除手动标记
 ensureAppItems(state,'yan',[{id:'aa',title:'新账本',emoji:'📒',image:'',iconExplicit:true}])
 entrance=room(state).items[0]
 assert.equal(entrance.props.emoji,'📒')
 assert.equal(entrance.props.image,'')
 assert.equal(entrance.props.iconCustom,false)
 // 手动换 emoji 清掉图片图标；iconCustom:false 回填本体图标
 state=op(state,{operation:'upsert_item',item:{id:entrance.id,props:{image:'data:image/png;base64,CCC'}}},widgets).state
 state=op(state,{operation:'upsert_item',item:{id:entrance.id,props:{emoji:'🌙'}}},widgets).state
 entrance=room(state).items[0]
 assert.equal(entrance.props.emoji,'🌙')
 assert.equal(entrance.props.image,'')
 state=op(state,{operation:'upsert_item',item:{id:entrance.id,props:{iconCustom:false}}},widgets).state
 entrance=room(state).items[0]
 assert.equal(entrance.props.iconCustom,false)
 assert.equal(entrance.props.emoji,'🧾')
 assert.equal(entrance.props.image,'https://example.com/a.png')
})

test('⑤ imageRef 解析成图片存入；拿不到/未解析真报错',async()=>{
 const fakeAlbum=new Map([['photo-1','data:image/jpeg;base64,ALBUM']])
 const resolve=async ref=>{
  if(ref.albumId)return fakeAlbum.get(ref.albumId)||null
  if(ref.messageId==='m1')return 'data:image/png;base64,CHAT'
  if(ref.latest)return 'data:image/png;base64,LATEST'
  return null
 }
 // 壁纸拿相册图
 let args={operation:'set_wallpaper',wallpaper:{mode:'image',imageRef:{albumId:'photo-1'}}}
 await resolveImageRefsInArgs(args,resolve)
 assert.equal(args.wallpaper.image,'data:image/jpeg;base64,ALBUM')
 assert.equal('imageRef' in args.wallpaper,false)
 let state=op(normalizeMiniPhone(null,people),args).state
 assert.equal(room(state).wallpaper.mode,'image')
 assert.equal(room(state).wallpaper.image,'data:image/jpeg;base64,ALBUM')
 // 照片积木拿聊天图、图标拿最近一张
 args={operation:'upsert_item',item:{id:'p1',type:'photo',props:{imageRef:{messageId:'m1'},caption:'聊天里的'}}}
 await resolveImageRefsInArgs(args,resolve)
 state=op(state,args).state
 assert.equal(room(state).items.find(i=>i.id==='p1').props.image,'data:image/png;base64,CHAT')
 args={operation:'upsert_item',item:{id:'i1',type:'icon',props:{label:'最近',imageRef:{latest:true},action:{kind:'none',target:''}}}}
 await resolveImageRefsInArgs(args,resolve)
 state=op(state,args).state
 assert.equal(room(state).items.find(i=>i.id==='i1').props.image,'data:image/png;base64,LATEST')
 // 拿不到：解析层抛错；形状不对抛错；未解析直达 apply 也抛错不静默丢
 await assert.rejects(()=>resolveImageRefsInArgs({wallpaper:{imageRef:{albumId:'ghost'}}},resolve),/拿不到/)
 await assert.rejects(()=>resolveImageRefsInArgs({wallpaper:{imageRef:{albumId:'photo-1',latest:true}}},resolve),/只能给一种/)
 assert.throws(()=>op(state,{operation:'set_wallpaper',wallpaper:{mode:'image',imageRef:{albumId:'photo-1'}}}),/未解析/)
 assert.throws(()=>op(state,{operation:'upsert_item',item:{id:'p2',type:'photo',props:{imageRef:{messageId:'m1'}}}}),/未解析/)
})

test('⑤ 能力清单与工具说明如实：删/挪/部分更新/imageRef 写明，不夸大',()=>{
 const caps=buildCapabilities({toolNames:['mini_phone_desktop','phone_widget_mount']})
 const row=caps.categories.find(c=>c.id==='theme-widget')
 assert.doesNotMatch(row.what,/全权布置/)
 assert.match(row.what,/operation=delete 真删/)
 assert.match(row.what,/部分更新/)
 assert.match(row.what,/imageRef/)
 assert.match(row.what,/公共客厅和底栏固定图标/)
 const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8')
 assert.match(app,/operation:'delete'|operation=delete/)
 assert.match(app,/folderId="top"/)
 assert.match(app,/只覆盖传了的字段/)
 assert.match(app,/存档（私人存档与共享存档/)
 const desktop=readFileSync(new URL('../src/PhoneDesktop.tsx',import.meta.url),'utf8')
 assert.match(desktop,/deletePhoneWidgetFromDesktop/)
 assert.match(desktop,/sharedWidgetStorageId\(result\.id\)/)
 assert.match(desktop,/listAlbum\(person\)/)
})
