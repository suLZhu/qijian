export const PULSE_EVENT: 'qijian:autonomy-pulse-changed'
export const PULSE_STORAGE_PREFIX: 'qijian.autonomyPulse.v1.'
export const PULSE_THRESHOLD: 80
export const PULSE_CALL_COOLDOWN_MS: number
export const PULSE_DRIVES: readonly ['missing','sharing','curiosity','moodSwing']
export const PULSE_CAPS: Readonly<{status:4;moment:2;game:1;message:1;call:1}>
export type PulseDrive = typeof PULSE_DRIVES[number]
export type Drive = PulseDrive
export type PulseActionType = keyof typeof PULSE_CAPS
export type ActionType = PulseActionType
export type PulseAction =
  | {type:'status';label:string;thought:string}
  | {type:'moment';text:string;visibility:'public'|'private'}
  | {type:'game';text:string}
  | {type:'message';text:string}
  | {type:'call'}
export type PulseDrives = Record<PulseDrive,number>
export type PulseCounts = Record<PulseActionType,number>
export type PulseTrace = {at:number;kind:'quiet'|'scored'|'decision'|'action'|'silent'|'failed'|'relief';dominant?:PulseDrive;delta?:number;action?:PulseActionType}
export type PulseSettings = {enabled:boolean;allowMessages:boolean;allowCalls:boolean;quietStart:string;quietEnd:string}
export type PulseState = PulseSettings & {
  drives:PulseDrives;nextAt:number;windowStart:number;windowEnd:number;cooldownUntil:number;callCooldownUntil:number;lastInteractionAt:number;
  day:string;counts:PulseCounts;trace:PulseTrace[];scoredAt:number;emotionAt:number;dreamAt:number;lockAt:number;
  hourBand:string;unresolvedCount:number;relievedIds:string[];sequence:number;runId:string;leaseUntil:number;
}
export type PulseEnvironment = {
  timeZone?:string;lastInteractionAt?:number;emotion?:{primary?:string;intensity?:number;updatedAt?:number};
  unresolvedCount?:number;dreamAt?:number;lockAt?:number;
}
export type PulseDecisionContext = {assistantId:string;dominant:PulseDrive;drives:PulseDrives;eligible:PulseActionType[];signal:AbortSignal}
export type PulseActionContext = {assistantId:string;dominant:PulseDrive;signal:AbortSignal;turnId:string;quiet:boolean;canFallback:boolean}
type PulseStorage = Pick<Storage,'getItem'|'setItem'>
export function readPulse(assistantId:string,storage?:PulseStorage):PulseState
export function configurePulse(assistantId:string,patch?:Partial<PulseSettings>,storage?:PulseStorage):PulseState
export function relievePulse(assistantId:string,interaction:{id:string;now?:number},storage?:PulseStorage):PulseState
export function pulseRemaining(state:PulseState,timeZone?:string,now?:number):PulseCounts
export function scorePulse(previous:PulseState,environment?:PulseEnvironment,now?:number):PulseState
export function parsePulseDecision(decision:unknown,eligible?:ReadonlyArray<PulseActionType>):PulseAction[]
export function createPulseRuntime(options:{
  storage?:PulseStorage;
  now?:()=>number;
  random?:()=>number;
  decide:(context:PulseDecisionContext)=>Promise<unknown>|unknown;
  apply:(action:PulseAction,context:PulseActionContext)=>Promise<void|boolean|'quiet-message'>|void|boolean|'quiet-message';
}):{tick:(assistantId:string,environment?:PulseEnvironment)=>Promise<boolean>;stop:()=>void}

export function pulseOwnerFromStorageKey(key:string):string
export function pulseStateForRestore(raw:string):PulseState
export function notifyPulseChanged(assistantId:string):void
