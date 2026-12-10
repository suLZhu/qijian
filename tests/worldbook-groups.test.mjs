import test from 'node:test'
import assert from 'node:assert/strict'
import {documentWorldbookSections,setWorldGroupEnabled,worldGroupFields} from '../src/worldbookGroups.mjs'
import {worldEntryMatches} from '../src/worldbookMatch.mjs'

test('group mute is separate from entry enable, assignment and matching',()=>{
 const a={id:'a',groupName:'人物',enabled:true,always:true,boundCharacters:['jay']}
 const b={id:'b',groupName:'人物',enabled:false,always:true,boundCharacters:['amy']}
 const old={id:'legacy',enabled:true,always:true}
 const rows=setWorldGroupEnabled([a,b,old],'人物',false)
 assert.equal(worldEntryMatches(rows[0],'',[]),false)
 assert.deepEqual(rows[0].boundCharacters,a.boundCharacters)
 assert.deepEqual(worldGroupFields(rows,' 人物 '),{groupName:'人物',groupMuted:true})
 const reset=setWorldGroupEnabled(rows,'人物',true)
 assert.equal(worldEntryMatches(reset[0],'',[]),true)
 assert.equal(worldEntryMatches(reset[1],'',[]),false)
 assert.equal(worldEntryMatches(reset[2],'',[]),true)
 assert.equal(rows[2],old)
})

test('import splits actual headings but preserves lead and literal code or numbered prose',()=>{
 const organized=documentWorldbookSections('导语\n## 一、人物\n正文 A\n```txt\n## 字面量\n```\n## 二、地点\n正文 B','手记.md',true)
 assert.deepEqual(organized,[
  {title:'手记',content:'导语'},
  {title:'一、人物',content:'正文 A\n```txt\n## 字面量\n```'},
  {title:'二、地点',content:'正文 B'},
 ])
 for(const content of ['1. 第一段\n2. 第二段','# 标题\n只一节']){
   assert.deepEqual(documentWorldbookSections(content,'手记.txt',true),[{title:'手记',content}])
 }
 assert.deepEqual(documentWorldbookSections('# A\n甲\n# B\n乙','手记.pdf',false),[{title:'手记',content:'# A\n甲\n# B\n乙'}])
})
