import {assertNoLeftoverRestoreJournal} from './restoreWriteGate.mjs'
export const CHAT_NOTEBOOK_KEY='ai-home.chatNotebook.v1'
export const CHAT_NOTE_LENGTH=4000
export const CHAT_NOTE_LIMIT=100

export function readChatNotes(storage){
  const raw=storage.getItem(CHAT_NOTEBOOK_KEY)
  if(raw===null)return []
  const notes=JSON.parse(raw)
  if(!Array.isArray(notes)||notes.length>CHAT_NOTE_LIMIT||new Set(notes.map(row=>row?.id)).size!==notes.length||
    notes.some(row=>typeof row?.id!=='string'||!row.id||typeof row.text!=='string'||!row.text.trim()||row.text.length>CHAT_NOTE_LENGTH||(row.pinned!==undefined&&typeof row.pinned!=='boolean'))){
    throw Error('记事本数据无法读取，原内容未改动。')
  }
  return notes.sort((a,b)=>Number(!!b.pinned)-Number(!!a.pinned))
}

// 只新建：已有便签不再提供编辑（展开看全文，点条目进输入栏）。
export function writeChatNote(storage,{text},makeId=()=>crypto.randomUUID()){
  assertNoLeftoverRestoreJournal(storage,'记事本写入')
  const notes=readChatNotes(storage)
  const body=text.trim()
  if(!body||body.length>CHAT_NOTE_LENGTH)throw Error('请输入 1–4000 字的便签。')
  if(notes.length>=CHAT_NOTE_LIMIT)throw Error('记事本已存满 100 条，请先整理几条。')
  const next=[{id:makeId(),text:body},...notes]
  storage.setItem(CHAT_NOTEBOOK_KEY,JSON.stringify(next))
  return readChatNotes(storage)
}

export function removeChatNote(storage,id){
  assertNoLeftoverRestoreJournal(storage,'记事本删除')
  const next=readChatNotes(storage).filter(row=>row.id!==id)
  storage.setItem(CHAT_NOTEBOOK_KEY,JSON.stringify(next))
  return next
}

export function toggleChatNotePin(storage,id){
  assertNoLeftoverRestoreJournal(storage,'记事本置顶')
  const next=readChatNotes(storage).map(row=>row.id===id?{...row,pinned:!row.pinned}:row)
  storage.setItem(CHAT_NOTEBOOK_KEY,JSON.stringify(next))
  return readChatNotes(storage)
}
