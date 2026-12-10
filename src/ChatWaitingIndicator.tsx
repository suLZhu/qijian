import './ChatWaitingIndicator.css'

export function ChatWaitingIndicator({label,className=''}:{label:string;className?:string}){
  return <span className={`qj-wait-indicator ${className}`} role="status">
    <svg className="qj-wait-indicator-trace" viewBox="0 0 62 18" aria-hidden="true" focusable="false">
      <path d="M2 10h58" className="qj-wait-indicator-baseline"/>
      <path d="M2 10h16l3-2 3 2h2l3-7 4 13 4-6h3l3-2 3 2h14" pathLength="100" className="qj-wait-indicator-beat"/>
    </svg>
    <span>{label}</span>
  </span>
}
