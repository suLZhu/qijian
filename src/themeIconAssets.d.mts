export const SHARED_ICON_ALIASES: Readonly<Record<string,string>>
export function isEmbeddedIcon(value:unknown):boolean
export function themeIconCandidate(value:unknown):string|undefined
export function isReadyThemeIcon(value:string):boolean
export function markThemeIconFailed(value:string):void
export function prepareThemeIcon(value:string):Promise<boolean>
export function supportsIconMasks(c?:typeof CSS):boolean
