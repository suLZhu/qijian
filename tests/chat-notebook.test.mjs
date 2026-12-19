import {test} from 'node:test'
import assert from 'node:assert/strict'
import {CHAT_NOTEBOOK_KEY,CHAT_NOTE_LENGTH,CHAT_NOTE_LIMIT,readChatNotes,writeChatNote,removeChatNote,toggleChatNotePin} from '../src/chatNotebook.mjs'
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
  assert.match(notebook,/qj-notebook-preview" aria-label="把这条便签放进输入栏"\s+onClick=\{\(\)=>\{insert\(note\.text\);close\(\)\}\}/)
  assert.match(notebook,/aria-label=\{expanded\?'收起这条便签':'展开这条便签看全文'\}/)
  assert.match(notebook,/<IconBook size=\{18\}\/>/)
  assert.doesNotMatch(notebook,/IconSend|sharing|编辑这条便签|IconEdit/)
  const css=readFileSync(new URL('../src/ChatNotebook.css',import.meta.url),'utf8')
  assert.match(css,/is-expanded \.qj-notebook-text\{display:block;-webkit-line-clamp:unset/)
  assert.match(css,/grid-template-columns:minmax\(0,1fr\) auto;column-gap:/)
})
