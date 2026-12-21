// 应用内轻量确认、提示和输入；每个请求只可结算一次。
import { recordUserNotice } from './safeMode.mjs'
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
  // 多选一：每个选项一个按钮，resolve 选项 value；取消 resolve false。
  choices?: { label: string; value: string; danger?: boolean }[]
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
  // 35：宿主还没挂载（首次打开/升级后）时排队等它挂上，不许静默丢弃
  // 提示——备份提醒这类弹窗曾因此一闪而过甚至根本没出现。
  if (signal?.aborted) return Promise.resolve(false)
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
  // 35：单向提示弹窗（备份提醒/导入失败等）记入应用报错，关掉也能回看。
  recordUserNotice(message, '提示弹窗 · ' + title)
  return confirmDialog({ title, message, confirmLabel: '知道了', hideCancel: true }).then(() => {})
}

export function subscribeDialog(fn: (state: DialogState | null) => void) {
  listener = fn
  if(current)fn(current)
  return () => {
    if (listener !== fn) return
    // 35：宿主重挂载（主题/布局切换）时保留当前与排队弹窗，
    // 下一个宿主订阅时继续显示，不许闪一下就被结算掉。
    listener = null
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
