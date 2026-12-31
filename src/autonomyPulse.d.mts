export const PULSE_EVENT: 'qijian:autonomy-pulse-changed'
export const PULSE_STORAGE_PREFIX: 'qijian.autonomyPulse.v1.'
export const PULSE_CALL_COOLDOWN_MS: number
export const PULSE_DRIVES: readonly ['missing','sharing','curiosity','moodSwing']
export type PulseDrive = typeof PULSE_DRIVES[number]
export type Drive = PulseDrive
export type PulseActionType = 'status'|'moment'|'game'|'message'|'call'
export type ActionType = PulseActionType
export type PulseAction =
  | {type:'status';label:string;thought:string}
  | {type:'game';text:string}
  | {type:'message';text:string}
  | {type:'call'}
export type PulseDrives = Record<PulseDrive,number>
export type PulseCounts = Record<PulseActionType,number>
export type PulseTrace = {at:number;kind:'quiet'|'scored'|'decision'|'action'|'silent'|'failed'|'relief';dominant?:PulseDrive;delta?:number;action?:PulseActionType}
export type PulseSettings = {enabled:boolean;allowMessages:boolean;allowCalls:boolean;quietStart:string;quietEnd:string;dailyMessageCap:number}
export type PulseState = PulseSettings & {
  quietConfigured:boolean;drives:PulseDrives;legacyNextAt:number;callCooldownUntil:number;lastInteractionAt:number;
  day:string;counts:PulseCounts;trace:PulseTrace[];scoredAt:number;emotionAt:number;dreamAt:number;lockAt:number;
  hourBand:string;unresolvedCount:number;relievedIds:string[];sequence:number;runId:string;leaseUntil:number;
}
export type PulseEnvironment = {
  timeZone?:string;lastInteractionAt?:number;emotion?:{primary?:string;intensity?:number;updatedAt?:number};
  unresolvedCount?:number;dreamAt?:number;lockAt?:number;
}
export type PulseDecisionContext = {assistantId:string;dominant:PulseDrive;drives:PulseDrives;eligible:PulseActionType[];signal:AbortSignal;turnId:string;pulseDue:boolean}
export type PulseActionContext = {assistantId:string;dominant:PulseDrive;signal:AbortSignal;turnId:string;quiet:boolean;canFallback:boolean}
type PulseStorage = Pick<Storage,'getItem'|'setItem'>
export function readPulse(assistantId:string,storage?:PulseStorage):PulseState
export function incomingCallAllowed(assistantId:string,storage?:PulseStorage):boolean
export function configurePulse(assistantId:string,patch?:Partial<PulseSettings>,storage?:PulseStorage):PulseState
export function relievePulse(assistantId:string,interaction:{id:string;now?:number;random?:()=>number},storage?:PulseStorage):PulseState
export const PULSE_MESSAGE_MIN_GAP_MS:number
export function pulseMessageTooSoon(lastUserAt:number,now?:number):boolean
export function pulseQuietUntil(state:PulseState,now?:number,timeZone?:string):number
export function pulseActivityCounts(state:PulseState,timeZone?:string,now?:number):PulseCounts
export type AutonomyGate={allowed:boolean;reason:''|'disabled';retryAt:number;usedToday:number;cap:number;messagesAllowed:boolean;capReached:boolean;capRetryAt:number;quiet:boolean;quietRetryAt:number;randomAllowed:boolean;message:string}
export function quietRetryStaggerMs(assistantId:string,retryAt:number):number
export function autonomyGateState(state:PulseState,options?:{now?:number;timeZone?:string}):AutonomyGate
export function autonomyGate(assistantId:string,options?:{now?:number;timeZone?:string;storage?:PulseStorage}):AutonomyGate
export function pulseDeliveryCapBlocked(gate:AutonomyGate,actionType:PulseActionType):boolean
export function pulseNextWakeAt(id:string,options?:{now?:number;timeZone?:string;storage?:PulseStorage}):number
export function recordAutonomyMessage(assistantId:string,options?:{now?:number;timeZone?:string;storage?:PulseStorage}):number|null
export function scorePulse(previous:PulseState,environment?:PulseEnvironment,now?:number):PulseState
export function parsePulseDecision(decision:unknown,eligible?:ReadonlyArray<PulseActionType>):PulseAction[]
export function classifyPulseDecision(decision:unknown,eligible?:ReadonlyArray<PulseActionType>,options?:{finishReason?:string}):{kind:'silent'|'actions'|'invalid';actions:PulseAction[]}
export function createPulseRuntime(options:{
  storage?:PulseStorage;
  now?:()=>number;
  random?:()=>number;
  decide:(context:PulseDecisionContext)=>Promise<unknown>|unknown;
  settled?:(result:{assistantId:string;turnId:string;applied:boolean;failed:boolean;aborted:boolean;outcome:'delivered'|'silent'|'deferred'|'failed'|'aborted'})=>Promise<void>|void;
  apply:(action:PulseAction,context:PulseActionContext)=>Promise<void|boolean|'quiet-message'>|void|boolean|'quiet-message';
}):{tick:(assistantId:string,environment?:PulseEnvironment,options?:{force?:boolean;background?:boolean;pulseDue?:boolean})=>Promise<boolean>;stop:()=>void}

export function pulseOwnerFromStorageKey(key:string):string
export function pulseStateForRestore(raw:string):PulseState
export function notifyPulseChanged(assistantId:string):void
export function autonomyDeliveryGate(assistantId:string,options?:{now?:number;timeZone?:string;storage?:PulseStorage;manual?:boolean}):AutonomyGate&{ok:boolean;deliveryReason:string}
export const PULSE_LEASE_MS:number
