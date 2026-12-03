import test from 'node:test'
import assert from 'node:assert/strict'
import {arrangePhoneLayout,editPhoneLayout,importPhoneLayout,phoneLayoutJSON,serializePhoneLayoutForStorage,phoneLayoutKey,PHONE_SIZES} from '../src/phoneGrid.mjs'
const registry={memory:{sizes:Object.keys(PHONE_SIZES),normalizeState:value=>({count:Number.isInteger(value?.count)?value.count:0})},dream:{sizes:['2×1','2×2','4×2','4×4']}}
const item=(id,options={})=>({id,type:'memory',x:0,y:0,size:'1×1',hidden:false,state:{},...options})
function assertNonOverlapping(layout){
  const cells=new Set()
  for(const row of layout.filter(x=>!x.hidden)){
    const [width,height]=PHONE_SIZES[row.size]
    for(let y=row.y;y<row.y+height;y++)for(let x=row.x;x<row.x+width;x++){
      const cell=[x,y].join(',')
      assert.ok(x>=0&&x<4)
      assert.ok(!cells.has(cell),cell)
      cells.add(cell)
    }
  }
}
test('五种尺寸均能占格，移动目标优先占位，隐藏释放空间',()=>{
  const layout=arrangePhoneLayout(Object.keys(PHONE_SIZES).map((size,i)=>item('a'+i,{size})),registry)
  assertNonOverlapping(layout)
  const edited=editPhoneLayout(layout,'a4',{x:3,y:0},registry)
  assert.deepEqual([edited[4].x,edited[4].y],[0,0])
  assertNonOverlapping(edited)
  assertNonOverlapping(editPhoneLayout(edited,'a4',{hidden:true},registry))
  assert.deepEqual(arrangePhoneLayout(edited,registry),edited)
})
test('桌面与单卡 JSON 往返并重分配编号，非法数据不能覆盖当前布局',()=>{
  const initial=arrangePhoneLayout([item('memory',{state:{count:2,secret:'ignored'}})],registry)
  assert.deepEqual(importPhoneLayout(phoneLayoutJSON(initial),[],registry),initial)
  const merged=importPhoneLayout(phoneLayoutJSON(initial,'widget'),initial,registry,()=> 'imported')
  assert.deepEqual(merged.map(row=>row.id),['memory','imported'])
  assert.deepEqual(merged[1].state,{count:2})
  assertNonOverlapping(merged)
  for(const rows of [[item('x',{type:'__proto__'})],[item('x'),item('x')],[item('x',{x:-1})],[item('x',{type:'dream',size:'1×1'})]])assert.throws(()=>importPhoneLayout(phoneLayoutJSON(rows),initial,registry))
  assert.throws(()=>importPhoneLayout(phoneLayoutJSON(Array.from({length:49},(_,i)=>item('id'+i))),[],registry))
  assert.equal(initial.length,1)
})
test('桌面键按助手和现有四维分区隔离',()=>{
  const base={workspaceId:'local',userId:'local',personaVersion:'1'}
  const keys=[phoneLayoutKey('a'),phoneLayoutKey('b'),...Object.keys(base).map(key=>phoneLayoutKey('a',{...base,[key]:'different'}))]
  assert.equal(new Set(keys).size,5)
})

test('手机桌面拒绝写入超出可恢复长度的布局',()=>{
  const normal=[item('small')]
  assert.equal(serializePhoneLayoutForStorage(normal),phoneLayoutJSON(normal))
  assert.throws(()=>serializePhoneLayoutForStorage([item('oversize',{state:{html:'a'.repeat(128001)}})]),/桌面内容过大/)
})
