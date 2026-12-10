import './ChatWaitingIndicator.css'

export function ChatWaitingIndicator({label,className=''}:{label:string;className?:string}){
  return <span className={`qj-wait-indicator ${className}`} role="status">
    <span className="qj-wait-indicator-track" aria-hidden="true"/>
    <span>{label}</span>
  </span>
}
