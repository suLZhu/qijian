import { IconMinus, IconPlus } from './icons'
/* 213: 几何统一在 base-layout.css。只剩实际在用的 UiStepper。 */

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

