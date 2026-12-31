export function observeAuxiliaryRequest(input: {
  storage: Storage
  person: string
  trigger: string
  body: {messages:{role:string;content:unknown}[]}
  request: () => Promise<Response>
  identify: (response:Response) => {model:string;vendorId:string;vendor:string;subscription:boolean;site?:string;known?:boolean;routeTrace?:string}
}): Promise<Response>
export function noThinkingParams(model: string): Record<string, unknown>
