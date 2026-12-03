import { useEffect, useRef, useState } from 'react'
import { subscribeDialog, resolveDialog, type DialogOptions } from './uiDialog'
import { pushBackHandler } from './backStack.mjs'
import './UiDialog.css'

type State = { options: DialogOptions } | null

// 全局确认框：管理焦点和返回行为，调用方继续使用 Promise<boolean>。
export function UiDialogHost() {
  const [state, setState] = useState<State>(null)
  const [input, setInput] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  useEffect(() => subscribeDialog(next => {setInput(''); setState(next)}), [])
  useEffect(() => {
    if (!state) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const dialog = dialogRef.current
    const buttons = () => [...(dialog?.querySelectorAll<HTMLElement>('button:not(:disabled), textarea') || [])]
    // 危险操作优先聚焦取消，避免误确认。
    ;(dialog?.querySelector<HTMLElement>('.ui-dialog-cancel') || buttons()[0] || dialog)?.focus()
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); resolveDialog(false); return }
      if (event.key !== 'Tab') return
      const items = buttons()
      if (!items.length) { event.preventDefault(); dialog?.focus(); return }
      const index = items.indexOf(document.activeElement as HTMLElement)
      if (event.shiftKey && index <= 0) { event.preventDefault(); items[items.length - 1].focus() }
      else if (!event.shiftKey && (index === -1 || index === items.length - 1)) { event.preventDefault(); items[0].focus() }
    }
    document.addEventListener('keydown', keydown, true)
    const unregister = pushBackHandler(() => { resolveDialog(false); return true })
    return () => { document.removeEventListener('keydown', keydown, true); unregister(); if (previous?.isConnected) previous.focus() }
  }, [state])
  if (!state) return null
  const { options } = state
  return <div className="ui-dialog-scrim" onClick={() => resolveDialog(false)}>
    <div ref={dialogRef} tabIndex={-1} className={'ui-dialog'+(options.layout==='conversation-delete'?' ui-dialog--conversation-delete':'')} role="dialog" aria-modal="true" aria-label={options.title || '确认'} aria-describedby="ui-dialog-message" onClick={event => event.stopPropagation()}>
      {options.title && <b className="ui-dialog-title">{options.title}</b>}
      <p id="ui-dialog-message" className="ui-dialog-message">{options.message}</p>
      {options.inputLabel && <label className="ui-dialog-input">
        <span>{options.inputLabel}</span><textarea maxLength={120} rows={3} value={input} onChange={event=>setInput(event.target.value)}/>
      </label>}
      <div className="ui-dialog-actions">
        {!options.hideCancel && <button type="button" className="ui-dialog-cancel" onClick={() => resolveDialog(false)}>{options.cancelLabel || '取消'}</button>}
        {options.alternativeLabel && <button type="button" className="ui-dialog-alternative" title={options.alternativeLabel} disabled={!!options.inputLabel && !input.trim()} onClick={()=>resolveDialog(options.inputLabel ? input.trim() : 'alternative')}>{options.alternativeLabel}</button>}
        {!options.hideConfirm && <button type="button" title={options.confirmLabel} className={'ui-dialog-ok' + (options.danger ? ' danger' : '')} onClick={() => resolveDialog(true)}>{options.confirmLabel || '确定'}</button>}
      </div>
    </div>
  </div>
}
