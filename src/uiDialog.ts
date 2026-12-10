// 应用内轻量确认、提示和输入；每个请求只可结算一次。
export type DialogOptions = {
  title?: string
  message: string
  confirmLabel?: string
  cancelLabel?: string
  danger?: boolean
  hideCancel?: boolean
  hideConfirm?: boolean
  inputLabel?: string
  inputMode?: 'text'
  inputInitialValue?: string
  inputPlaceholder?: string
  inputMaxLength?: number
  inputAllowEmpty?: boolean
  layout?: 'conversation-delete' | 'tool-detail'
}

type DialogResult = boolean | string
export type DialogState = { id: number; options: DialogOptions; resolve: (value: DialogResult) => void }

let listener: ((state: DialogState | null) => void) | null = null
let current: DialogState | null = null
let sequence=0
const pending: DialogState[] = []

export function confirmDialog(input: DialogOptions | string, signal?:AbortSignal): Promise<boolean> {
  const options: DialogOptions = typeof input === 'string' ? { message: input } : input
  return showDialog(options,signal).then(result=>result === true)
}

export function chooseDialog(options: DialogOptions): Promise<DialogResult> {
  return showDialog(options)
}

function showDialog(options: DialogOptions, signal?:AbortSignal): Promise<DialogResult> {
  // If the page has been left, cancel rather than authorize an irreversible
  // action using a different, unthemed native browser prompt.
  if (!listener||signal?.aborted) return Promise.resolve(false)
  return new Promise(resolve => {
    const next:DialogState = { id:++sequence, options, resolve:value=>{
      signal?.removeEventListener('abort',abort)
      resolve(value)
    } }
    function abort(){
      if(current?.id===next.id){resolveDialog(next.id,false);return}
      const i=pending.findIndex(entry=>entry.id===next.id)
      if(i>=0)pending.splice(i,1)[0].resolve(false)
    }
    if (current) pending.push(next)
    else { current = next; listener?.(current) }
    signal?.addEventListener('abort',abort,{once:true})
    if(signal?.aborted)abort()
  })
}

export function alertDialog(message: string, title = '提示'): Promise<void> {
  return confirmDialog({ title, message, confirmLabel: '知道了', hideCancel: true }).then(() => {})
}

export function subscribeDialog(fn: (state: DialogState | null) => void) {
  listener = fn
  if(current)fn(current)
  return () => {
    if (listener !== fn) return
    listener = null
    current?.resolve(false)
    current=null
    for(const entry of pending.splice(0))entry.resolve(false)
  }
}

export function resolveDialog(id:number,value: DialogResult) {
  const state = current
  // A stale click/Enter/Escape or back handler must not confirm the next request.
  if (!state||state.id!==id) return
  current = pending.shift() || null
  listener?.(current)
  state.resolve(value)
}
