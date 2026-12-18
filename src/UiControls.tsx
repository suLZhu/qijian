import type { ReactNode } from 'react'
import { IconMinus, IconPlus } from './icons'
/* 213: 几何统一在 base-layout.css */

/* 210 全站公共控件：几何在 base-layout.css，颜色全部走 skin 变量。
   开关保留原生 checkbox 语义与事件，只换渲染为 40×22 紧凑滑动开关，
   既有绑定/启停逻辑与选择器不受影响。 */

export function UiSwitch({ checked, onChange, label, ariaLabel, disabled }: {
  checked: boolean
  onChange: (checked: boolean) => void
  label?: ReactNode
  ariaLabel?: string
  disabled?: boolean
}) {
  const input = <input type="checkbox" className="ui-switch" checked={checked} disabled={disabled}
    aria-label={ariaLabel} onChange={event => onChange(event.target.checked)} />
  if (label === undefined) return input
  return <label className="ui-row" style={{ justifyContent: 'space-between' }}>
    <span style={{ minInlineSize: 0 }}>{label}</span>{input}
  </label>
}

export function UiStepper({ value, min, max, step = 1, unit = '', ariaLabel, onChange, disabled }: {
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  ariaLabel: string
  onChange: (value: number) => void
  disabled?: boolean
}) {
  const clamp = (next: number) => Math.min(max, Math.max(min, Math.round(next / step) * step))
  return <span className="ui-stepper" role="group" aria-label={ariaLabel}>
    <button type="button" data-icon-action="" aria-label={`${ariaLabel}减少`} disabled={disabled || value <= min}
      onClick={() => onChange(clamp(value - step))}><IconMinus size={16} /></button>
    <output aria-label={ariaLabel}>{value}{unit}</output>
    <button type="button" data-icon-action="" aria-label={`${ariaLabel}增加`} disabled={disabled || value >= max}
      onClick={() => onChange(clamp(value + step))}><IconPlus size={16} /></button>
  </span>
}

export function UiTag({ active, dot, children, onClick, title }: {
  active?: boolean
  dot?: 'ok' | 'bad' | 'idle'
  children: ReactNode
  onClick?: () => void
  title?: string
}) {
  const inner = <>
    {dot && <i className={'ui-dot' + (dot === 'ok' ? ' is-ok' : dot === 'bad' ? ' is-bad' : '')} aria-hidden="true" />}
    <span>{children}</span>
  </>
  if (!onClick) return <span className={'ui-tag' + (active ? ' is-active' : '')} title={title}>{inner}</span>
  return <button type="button" className={'ui-tag' + (active ? ' is-active' : '')} title={title}
    aria-pressed={active} onClick={onClick}>{inner}</button>
}

export function UiFilterRow<T extends string>({ value, options, onChange, ariaLabel }: {
  value: T
  options: { value: T; label: string }[]
  onChange: (value: T) => void
  ariaLabel: string
}) {
  return <div className="ui-filter-row" role="group" aria-label={ariaLabel}>
    {options.map(option => <button key={option.value} type="button"
      className={option.value === value ? 'is-active' : ''}
      aria-pressed={option.value === value}
      onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}

export function UiEmpty({ children }: { children: ReactNode }) {
  return <div className="ui-empty">{children}</div>
}
