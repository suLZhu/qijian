type GroupFields={groupName?: string; groupMuted?: boolean}
export function worldGroupName(raw:unknown):string
export function isWorldGroupMuted(entry:GroupFields|null|undefined):boolean
export function worldGroupFields(entries:readonly GroupFields[],name:unknown,fallbackMuted?:boolean):GroupFields
export function setWorldGroupEnabled<T extends GroupFields>(entries:T[],name:string,enabled:boolean):T[]
export function documentWorldbookSections(text:string,filename:string,detectHeadings:boolean):Array<{title:string;content:string}>
