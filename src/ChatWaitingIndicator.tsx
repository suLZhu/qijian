import {useId} from 'react'
import './ChatWaitingIndicator.css'

const tracePath = 'M2 10h16l3-2 3 2h2l3-7 4 13 4-6h3l3-2 3 2h14'

export function ChatWaitingIndicator({label,className=''}:{label:string;className?:string}){
  const gradientId = useId()
  return <span className={`qj-wait-indicator ${className}`} role="status">
    <svg className="qj-wait-indicator-trace" viewBox="0 0 62 18" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={gradientId} gradientUnits="userSpaceOnUse" x1="2" y1="0" x2="60" y2="0">
          <stop offset="0" stopColor="#378579"/>
          <stop offset=".52" stopColor="#bf5b83"/>
          <stop offset="1" stopColor="#7866b7"/>
        </linearGradient>
      </defs>
      <path d={tracePath} stroke={`url(#${gradientId})`} className="qj-wait-indicator-track"/>
      <path d={tracePath} stroke={`url(#${gradientId})`} pathLength="100" className="qj-wait-indicator-beat"/>
    </svg>
    <span className="qj-wait-indicator-label">{label}</span>
  </span>
}
