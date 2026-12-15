import type {InputHTMLAttributes} from 'react'
import './MaskedInput.css'

type Props = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'autoComplete' | 'autoCorrect' | 'autoCapitalize' | 'spellCheck'> & {
  revealed?: boolean
}

// Password input classification can switch Android to its restricted keyboard.
// Mask the ordinary text input visually, allowing keyboard paste without auto-reading the clipboard.
export function MaskedInput({revealed=false, inputMode='text', onCopy, onCut, ...props}:Props){
  const canMask = typeof CSS !== 'undefined' && CSS.supports('-webkit-text-security','disc')
  return <input {...props} type={canMask||revealed?'text':'password'} inputMode={inputMode}
    autoComplete="off" autoCorrect="off" autoCapitalize="none" spellCheck={false}
    data-qj-mask={revealed?'revealed':'masked'}
    onCopy={e=>{if(!revealed)e.preventDefault();onCopy?.(e)}}
    onCut={e=>{if(!revealed)e.preventDefault();onCut?.(e)}}/>
}
