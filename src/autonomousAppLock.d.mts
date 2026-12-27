export type AutonomousLockMinutes = 10|20|30
export type AutonomousLockStatus = {
  enabled:boolean;assistantId:string;owners?:string[];packagesByOwner?:Record<string,string[]>;pkg:string;packages:string[];eligible:boolean;session:string;
  foregroundSince:number;lockedUntil:number;lockedPkg?:string;label?:string;hasPin:boolean;accessibility:boolean;
  usageAccess:boolean;lockOwner?:string;lockMessage?:string;lockEmotion?:string;playClicks?:number;allowedPackages?:string[];usage?:Array<{pkg:string;label:string;usedMs:number}>;installed?:boolean
}
export const AUTONOMOUS_LOCK_OPTIONS: readonly AutonomousLockMinutes[]
export const AUTONOMOUS_LOCK_IDLE_MS:number
export const AUTONOMOUS_LOCK_MIN_FOREGROUND_MS:number
export function autonomousAppLockAvailable():boolean
export function setNativeAppLockTheme(palette:Record<'background'|'surface'|'text'|'muted'|'line'|'accent'|'danger',string>&{motif:boolean;motifOpacity?:number;panel?:string;scrim?:string}):Promise<boolean>
export function readAutonomousAppLock(includeUsage?:boolean):Promise<AutonomousLockStatus|null>
export function configureAutonomousAppLock(assistantId:string, packages:readonly string[], enabled:boolean):Promise<boolean>
export function openAutonomousUsageSettings():Promise<boolean>
export function applyAutonomousAppLock(args:{assistantId:string;pkg:string;session:string;minutes:AutonomousLockMinutes;message?:string;emotion?:string;reason?:string}):Promise<boolean>
export function cleanLockText(value:unknown,max?:number):string
export function syncLockPlayProfile(profile:any):Promise<boolean>
export function consumeLockEvent():Promise<any>
export function normalizeChatUnlockArgs(args:unknown):{message:string;emotion:string}|null
export function releaseAutonomousAppLockWithCard(assistantId:string,expectedPackage:string,args?:{message?:string;emotion?:string}):Promise<{ok:boolean;card:any}>
export function releaseAutonomousAppLock(assistantId:string,expectedPackage:string,args?:{message?:string;emotion?:string}):Promise<boolean>
export function lockEnabledOwners(state:AutonomousLockStatus|null):string[]
export function lockPackagesFor(state:AutonomousLockStatus|null,assistantId:string):string[]
export function canMountChatAppLock(state:AutonomousLockStatus|null,assistantId:string):boolean
export function appLockToolSchemas(options?:{canLock?:boolean;canQuery?:boolean;canUnlock?:boolean;lockedLabel?:string}):any[]
export const APP_LOCK_TOOL_NAMES: readonly string[]
export function normalizeChatAppLockArgs(args:unknown):{app:string;minutes:AutonomousLockMinutes;message:string;emotion:string;reason:string}|null
export function applyChatAppLock(assistantId:string,request:{app:string;minutes:AutonomousLockMinutes;message?:string;emotion?:string;reason?:string}):Promise<boolean>
export function requestsAutonomousUnlock(text:string):boolean
export function autonomousLockContext(state:AutonomousLockStatus|null,lastUserAt:number,now?:number,sentinelWatching?:boolean,dutyId?:string):null|{
  assistantId:string;pkg:string;session:string;lastUserAt:number;appLabel:string;idleMinutes:number;foregroundMinutes:number
}
export type AutonomousDecision = {action:'ignore'}|{action:'remind';message:string}|{action:'lock';minutes:AutonomousLockMinutes;message:string}
export function parseAutonomousDecision(content:unknown):AutonomousDecision|null
export function createAutonomousLockRuntime(options:{
  readState?:()=>Promise<AutonomousLockStatus|null>;lastUserAt:(assistantId:string)=>number;
  requestDecision:(assistantId:string,context:{app:string;idleMinutes:number;foregroundMinutes:number},signal:AbortSignal)=>Promise<unknown>;
  apply?:typeof applyAutonomousAppLock;publish?:(assistantId:string,decision:Exclude<AutonomousDecision,{action:'ignore'}>,meta?:{runId:string;pkg:string;session:string})=>void|Promise<void>;
  clock?:()=>number;storage?:()=>Storage|undefined;sentinelWatching?:(assistantId:string)=>boolean|string;sentinelStopped?:(assistantId:string)=>boolean;onTickState?:(state:any)=>void;onForeground?:(assistantId:string,app:{label:string;pkg:string})=>void;autonomyGate?:(assistantId:string)=>{allowed:boolean;reason?:string;retryAt?:number;message?:string;messagesAllowed?:boolean};
}):{tick:()=>Promise<void>;stop:()=>void}
export function unlockAutonomousAppLock(assistantId:string):Promise<boolean>
export const AUTONOMOUS_LOCK_COOLDOWN_KEY:string
export const AUTONOMOUS_REMIND_COOLDOWN_MS:number
