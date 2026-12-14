export const desktopOrderKey:string
export function desktopItemKey(owner:string,id:string):string
export function desktopPlayers(storage:Storage,owner:string,id:string,available:string[]):string[]
export function saveDesktopPlayers(storage:Storage,owner:string,id:string,available:string[],shared:boolean):void
export function orderDesktopItems<T extends {key:string}>(items:T[],order:string[]):T[]
