import {test} from 'node:test'
import assert from 'node:assert/strict'
import {applyMiniPhoneOperation,contrastText,enterSpace,MINI_PHONE_KEY,normalizeMiniPhone,spaceForAssistant} from '../src/miniPhone.mjs'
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
 assert.equal(state.spaces.space_1.items.find(i=>i.kind==='widget').folderId,folderId)
 out=applyMiniPhoneOperation(state,'yan',{operation:'add_note',title:'便签',text:'今天也要好好吃饭'}, {widgets})
 state=out.state
 // 改另一位 / 公共空间一律拒绝
 assert.throws(()=>applyMiniPhoneOperation(state,'yan',{operation:'set_wallpaper',spaceId:'space_2',themeBgColor:'#000000'}),/只能改自己/)
 assert.throws(()=>applyMiniPhoneOperation(state,'shuo',{operation:'remove_item',id:folderId}),/没有这个/)
 // 删文件夹不删子项
 out=applyMiniPhoneOperation(state,'yan',{operation:'remove_item',id:folderId}, {widgets})
 state=out.state
 assert.equal(state.spaces.space_1.items.find(i=>i.kind==='widget').folderId,null)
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
