export function observeAuxiliaryRequest(input: {
  storage: Storage
  person: string
  trigger: string
  body: {messages:{role:string;content:unknown}[]}
  request: () => Promise<Response>
  identify: (response:Response) => {model:string;vendorId:string;vendor:string;subscription:boolean;site?:string;known?:boolean;routeTrace?:string}
}): Promise<Response>
export function shouldRedactOrganizeAmounts(input?:{slotVendorId?:string;chatVendorId?:string;directChat?:boolean}):boolean
export function resolveAuxiliarySlot<V extends {id:string;enabled?:boolean}>(preferred:{vendorId:string;model:string}|undefined,vendors:V[]):{slot:{vendorId:string;model:string}|undefined;vendor:V|undefined;fallback:boolean}
