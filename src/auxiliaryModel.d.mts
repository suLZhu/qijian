export function observeAuxiliaryRequest(input: {
  storage: Storage
  person: string
  trigger: string
  body: {messages:{role:string;content:unknown}[]}
  request: () => Promise<Response>
  identify: (response:Response) => {model:string;vendorId:string;vendor:string;subscription:boolean;site?:string;known?:boolean;routeTrace?:string}
}): Promise<Response>
export function resolveAuxiliarySlot<V extends {id:string;enabled?:boolean}>(preferred:{vendorId:string;model:string}|undefined,vendors:V[]):{slot:{vendorId:string;model:string}|undefined;vendor:V|undefined;fallback:boolean}
export function noThinkingParams(model: string): Record<string, unknown>
export declare const auxiliarySlotKey: (person: string) => string
export function readAuxiliarySlot(person: string, storage?: Storage): {vendorId:string;model:string} | null
export function writeAuxiliarySlot(person: string, slot: {vendorId:string;model:string} | null, storage?: Storage): {vendorId:string;model:string} | null
export function isBackgroundAuxTrigger(trigger: string): boolean
