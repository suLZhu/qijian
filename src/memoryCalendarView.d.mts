type MemoryCalendarInput={
  source?:{occurredAt?:string}|null
  occurredAt?:string
  createdAt?:string
}
export function memoryDisplayDate(record:MemoryCalendarInput):{day:string;order:number;kind:'occurred'|'created'}|null
export function groupMemoryRecordsByMonth<T extends MemoryCalendarInput>(records:readonly T[]):{
  years:{year:string;count:number;months:{month:string;records:T[]}[]}[]
  undated:T[]
}
