import type {PulseAction} from './autonomyPulse.mjs'
export const PULSE_SURFACE_EVENT:string
export const PULSE_POSTS:string
export function readPulseSurface(assistantId:string,storage?:Storage):{status:{id:string;at:string;label:string;thought:string}|null;game:{id:string;at:string;text:string}|null;lastLockAt:number}
export function readPulseThreads(assistantId?:string,storage?:Storage,taggedRecords?:unknown[]):{id:string;text:string}[]
export function recordPulseLock(assistantId:string,now?:number,storage?:Storage):boolean
export function publishPulseSurface(assistantId:string,action:PulseAction,turnId:string,now?:number,storage?:Storage):boolean

export const PULSE_SURFACE_STORAGE_KEY:'qijian.pulse.surfaces.v1'
export function pulseSurfacesForRestore(raw:string):Record<string,ReturnType<typeof readPulseSurface>>
export function notifyPulseSurfaceChanged(assistantId:string):void
