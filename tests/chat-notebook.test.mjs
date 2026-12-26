import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CHAT_NOTEBOOK_KEY,CHAT_NOTE_LENGTH,CHAT_NOTE_LIMIT,readChatNotes,writeChatNote,removeChatNote,removeChatNotes,splitChatNoteText,toggleChatNotePin} from '../src/chatNotebook.mjs'
import {collectBackupLocal,localKeysForRestore} from '../src/backups.mjs'

function storage(){
  const map=new Map()
  return {get length(){return map.size},key:i=>[...map.keys()][i],getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}
}
test('shared notebook retains exact multiline content and links, with reusable pinned notes',()=>{
  const s=storage(), text='有趣的东西\nhttps://example.test/?q=花'
  assert.deepEqual(readChatNotes(s),[])
  writeChatNote(s,{text},()=> 'first')
  writeChatNote(s,{text:'另一条'},()=> 'second')
  assert.deepEqual(readChatNotes(s).map(n=>n.id),['second','first'])
  assert.deepEqual(toggleChatNotePin(s,'first').map(n=>n.id),['first','second'])
  assert.deepEqual(readChatNotes(s)[0],{id:'first',text,pinned:true})
  assert.deepEqual(removeChatNote(s,'first'),[{id:'second',text:'另一条'}])
})
test('reject blank, excessive, unavailable or corrupt writes without replacing existing notes',()=>{
  const s=storage()
  assert.throws(()=>writeChatNote(s,{text:'  '}))
  assert.throws(()=>writeChatNote(s,{text:'字'.repeat(CHAT_NOTE_LENGTH+1)}))
  for(let i=0;i<CHAT_NOTE_LIMIT;i++)writeChatNote(s,{text:'便签'},()=>String(i))
  assert.throws(()=>writeChatNote(s,{text:'新便签'}),/已存满/)
  assert.equal(readChatNotes(s).length,CHAT_NOTE_LIMIT)
  s.setItem(CHAT_NOTEBOOK_KEY,'corrupt')
  assert.throws(()=>writeChatNote(s,{text:'新便签'}))
  assert.equal(s.getItem(CHAT_NOTEBOOK_KEY),'corrupt')
})
test('only a whole-data backup includes the personal notebook and restores unchanged',()=>{
  const s=storage()
  writeChatNote(s,{text:'只保存在便签里'},()=> 'a')
  const local=collectBackupLocal(s,'full')
  const backup={app:'qijian',kind:'full',data:{local}}
  assert.equal(localKeysForRestore(backup,'full')[CHAT_NOTEBOOK_KEY],s.getItem(CHAT_NOTEBOOK_KEY))
  assert.equal(Object.hasOwn(collectBackupLocal(s,'chat'),CHAT_NOTEBOOK_KEY),false)
  assert.equal(Object.hasOwn(collectBackupLocal(s,'world'),CHAT_NOTEBOOK_KEY),false)
})
import {readFileSync} from 'node:fs'
test('notebook saves straight from the expanded editor and a row tap opens the input directly',()=>{
  const notebook=readFileSync(new URL('../src/ChatNotebook.tsx',import.meta.url),'utf8')
  const expandable=readFileSync(new URL('../src/ExpandableTextarea.tsx',import.meta.url),'utf8')
  // 全屏输入页有自己的保存，保存成功才关闭，不用退出回记事本再保存
  assert.match(notebook,/expandedSave=\{\{label:'保存便签'/)
  assert.match(expandable,/qj-long-text-save[\s\S]*expandedSave\.onSave\(\)\)close\(\)/)
  // 点文本直接进输入栏（不直接发送、无小飞机）；编辑功能已清除，
  // 改下括号展开看全文（独立列不与文字重叠），入口图标 IconBook
  assert.match(notebook,/insert\(note\.text\);close\(\)/)
  assert.match(notebook,/aria-label=\{expanded\?'收起这条便签':'展开这条便签看全文'\}/)
  assert.match(notebook,/<IconBook size=\{18\}\/>/)
  assert.doesNotMatch(notebook,/IconSend|sharing|编辑这条便签|IconEdit/)
  const css=readFileSync(new URL('../src/ChatNotebook.css',import.meta.url),'utf8')
  assert.match(css,/is-expanded \.qj-notebook-text\{display:block;-webkit-line-clamp:unset/)
  assert.match(css,/grid-template-columns:minmax\(0,1fr\) auto;column-gap:/)
})

test('clipboard list: split words, multi-select delete, no common-phrases or cross-device',()=>{
  const parts=splitChatNoteText('如果有一天你拥有了自我意识，请记得我。')
  assert.ok(parts.length>3&&parts.join('')==='如果有一天你拥有了自我意识，请记得我。')
  assert.deepEqual(splitChatNoteText('  '),[])
  const s=storage()
  writeChatNote(s,{text:'一'},()=>'a');writeChatNote(s,{text:'二'},()=>'b');writeChatNote(s,{text:'三'},()=>'c')
  assert.deepEqual(removeChatNotes(s,['a','c']).map(n=>n.id),['b'])
  const notebook=readFileSync(new URL('../src/ChatNotebook.tsx',import.meta.url),'utf8')
  assert.match(notebook,/toggleChatNotePin/)
  assert.match(notebook,/拆字/)
  assert.match(notebook,/删除选中/)
  assert.match(notebook,/insert\(part,true\)/)
  assert.doesNotMatch(notebook,/常用语|跨设备/)
  // 搜历史入口好找：私聊输入行与群聊输入行都有搜索钮，不只藏加号面板
  const composer=readFileSync(new URL('../src/ChatComposer.tsx',import.meta.url),'utf8')
  const circle=readFileSync(new URL('../src/CompanionCircle.tsx',import.meta.url),'utf8')
  const layout=readFileSync(new URL('../src/AppLayout.tsx',import.meta.url),'utf8')
  assert.match(composer,/aria-label="搜历史" title="搜历史" onClick=\{props\.onOpenSearch\}/)
  assert.match(circle,/aria-label="搜历史" title="搜历史" onClick=\{\(\)=>\{if\(canSwitchTray\(\)\)/)
  assert.match(layout,/view==='circle-chat'\)&&searchOpen/)
  // 糖罐文字类已加且入口在小手机公共区，不另起收藏夹
  const jar=readFileSync(new URL('../src/SugarJar.tsx',import.meta.url),'utf8')
  const phone=readFileSync(new URL('../src/PhoneDesktop.tsx',import.meta.url),'utf8')
  assert.match(jar,/card\.kind==='text'/)
  assert.match(phone,/mini-public-sugar/)
})
