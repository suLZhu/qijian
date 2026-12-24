import type {ReactNode} from 'react'
import './PhoneObjectIcon.css'

// Fancy fixed-entry artwork is CSS scoped; custom assistant icons stay untouched.
export function PhoneObjectIcon({kind,children}:{kind:string;children:ReactNode}){
  return <span className="phone-object-icon" data-object={kind} aria-hidden="true"><span className="phone-object-fallback">{children}</span></span>
}
