import type {MemoryRecord} from './memoryGovernance'
import type {MemoryRecallContext} from './memoryPrivacy.mjs'
type Hint={value:string;positive:boolean}
type Message={id?:string;role?:string;at?:string;content?:string}
type Session={id:string;archived?:boolean;updatedAt?:string;messages?:Message[]}
type Handoff={person:string;source:(Message&{sessionId:string})|null}
export type MemoryFactAction={id?:string;kind:'supersede'|'retract'|'work';quote?:string;newContent?:string;preference?:Hint;
 expectedUpdatedAt?:string;workState?:'open'|'closed';evidence?:{sessionId:string;id:string;at:string;text:string}}
export function parseLocalFactTurn(text:string):MemoryFactAction|null
export function changeLocalMemoryFact(person:string,action:MemoryFactAction,options?:{
 db?:IDBDatabase;now?:number;privacyContext?:MemoryRecallContext|null;privateSource?:(record:MemoryRecord)=>boolean;stillCurrent?:()=>boolean
}):Promise<{status:'saved'|'missing'|'stale'|'ambiguous'|'invalid'|'unchanged';previous?:MemoryRecord;record?:MemoryRecord|null}>
export function memoryContinuityLedger(person:string,db?:IDBDatabase):Promise<MemoryRecord[]>
export function memoryHistoryAllowed(message:Message,sessionId:string,ledger:MemoryRecord[],options?:{historyQuery?:boolean}):boolean
export function pastFactContext(ledger:MemoryRecord[],person:string,query:string,options?:{privacyContext?:MemoryRecallContext|null;sessionId?:string}):string
export function availableHandoff(storage:Storage,person:string,sessionId:string,conversations:Session[],history:Message[],now?:number):Handoff|null
export function formatMemoryHandoff(handoff:Handoff|null,ledger:MemoryRecord[],person:string,sourceAllowed?:(record:MemoryRecord)=>boolean):string
export function rememberMemoryHandoff(storage:Storage,person:string,sessionId:string,message:Message):void
