export interface ChatNote { id:string; text:string; pinned?:boolean }
type NoteStorage=Pick<Storage,'getItem'|'setItem'>
export const CHAT_NOTEBOOK_KEY:string
export const CHAT_NOTE_LENGTH:number
export const CHAT_NOTE_LIMIT:number
export function readChatNotes(storage:NoteStorage):ChatNote[]
export function writeChatNote(storage:NoteStorage,note:{text:string},makeId?:()=>string):ChatNote[]
export function removeChatNote(storage:NoteStorage,id:string):ChatNote[]
export function removeChatNotes(storage:NoteStorage,ids:string[]):ChatNote[]
export function splitChatNoteText(text:string):string[]
export function toggleChatNotePin(storage:NoteStorage,id:string):ChatNote[]
