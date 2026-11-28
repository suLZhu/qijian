import { useEffect, useRef, useState } from 'react'
import { IconCheck, IconChevronDown } from './icons'
import { pushBackHandler } from './backStack.mjs'

export type SoftOption = { value: string; label: string; disabled?: boolean }

// 统一的下拉：不用原生 <select>，Android WebView 就不会再弹那块又白又方的系统选择框。
// 点击后在页面内展开一张小卡片，选中项打勾，点外面 / 选中即收起。
export function SoftSelect({ value, options, onChange, ariaLabel, className = '', placeholder = '请选择', disabled = false }: {
  value: string
  options: SoftOption[]
  onChange: (value: string) => void
  ariaLabel?: string
  className?: string
  placeholder?: string
  disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [dropUp, setDropUp] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open || disabled) return
    const unregister = pushBackHandler(() => { setOpen(false); triggerRef.current?.focus(); return true })
    const close = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false)
    }
    const keydown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); triggerRef.current?.focus() }
    }
    document.addEventListener('pointerdown', close)
    document.addEventListener('keydown', keydown)
    return () => { unregister(); document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', keydown) }
  }, [open, disabled])
  const current = options.find(o => o.value === value)
  return <div ref={ref} className={'soft-select' + (className ? ' ' + className : '')}>
    <button ref={triggerRef} type="button" className="soft-select-trigger" aria-label={ariaLabel} aria-haspopup="listbox" aria-expanded={open && !disabled} disabled={disabled}
      onClick={() => {
        if (!open) {
          // 靠近屏幕底部时向上展开，避免菜单被键盘或底栏截断。
          const rect = ref.current?.getBoundingClientRect()
          setDropUp(window.innerHeight - (rect?.bottom || 0) < 300)
        }
        setOpen(v => !v)
      }}>
      <span>{current?.label || placeholder}</span><i aria-hidden="true"><IconChevronDown size={13}/></i>
    </button>
    {open && !disabled && <div className={'soft-select-menu' + (dropUp ? ' drop-up' : '')} role="listbox" aria-label={ariaLabel}>
      {options.length === 0 && <p className="soft-select-empty">暂无选项</p>}
      {options.map(o => <button type="button" role="option" aria-selected={o.value === value} key={o.value}
        disabled={o.disabled} className={'soft-select-option' + (o.value === value ? ' active' : '')}
        onClick={e => { e.preventDefault(); e.stopPropagation(); setOpen(false); onChange(o.value) }}>
        <span>{o.label}</span>{o.value === value && <b aria-hidden="true"><IconCheck size={13}/></b>}
      </button>)}
    </div>}
  </div>
}
