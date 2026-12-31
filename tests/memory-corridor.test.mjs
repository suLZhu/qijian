import test from 'node:test'
import assert from 'node:assert/strict'
import {groupCorridorMemories,corridorSceneFor} from '../src/memoryCorridor.mjs'

const dated=[
  {id:'invalid',createdAt:'broken'},
  {id:'june',createdAt:'2026-06-05T12:00:00',updatedAt:'2026-09-05T12:00:00'},
  {id:'actual',createdAt:'2026-08-21T12:00:00',source:{occurredAt:'2026-05-23T12:00:00'}},
  {id:'newest',createdAt:'2026-06-15T12:00:00'},
]

test('记忆真实日期优先，按本地月份分窗并倒序；未知归在末窗',()=>{
  assert.deepEqual(groupCorridorMemories(dated).map(group=>[group.key,group.records.map(row=>row.id)]),[
    ['2026-06',['newest','june']],['2026-05',['actual']],['undated',['invalid']],
  ])
})

test('搜索记录标题、关键词、正文和情绪；全角及多词查询一致',()=>{
  const records=[
    {id:1,title:'ＦＯＯ',summary:'窗户',content:'雨声',keywords:'晚风',emotion:{primaryEmotion:'思念'}},
    {id:2,title:'foo',content:'另一个词',keywords:'晚风'},
  ]
  assert.deepEqual(groupCorridorMemories(records,'FOO 雨声 晚风 思念')[0].records.map(row=>row.id),[1])
  assert.deepEqual(groupCorridorMemories(records,'不存在'),[])
  assert.deepEqual(groupCorridorMemories([]),[])
})

test('每月场景与本地昼夜独立，未知日期沿用当前月',()=>{
 const day=new Date(2026,11,20,12),night=new Date(2026,11,20,20)
 assert.deepEqual(corridorSceneFor('2026-03',day),{month:3,season:'spring',night:false})
 assert.deepEqual(corridorSceneFor('2026-07',night),{month:7,season:'summer',night:true})
 assert.equal(corridorSceneFor('2026-10',day).season,'autumn')
 assert.equal(corridorSceneFor('2026-01',day).season,'winter')
 assert.deepEqual(corridorSceneFor('undated',night),{month:12,season:'winter',night:true})
 assert.equal(corridorSceneFor('2026-02',new Date(2026,1,1,5,59)).night,true)
 assert.equal(corridorSceneFor('2026-02',new Date(2026,1,1,6)).night,false)
})
