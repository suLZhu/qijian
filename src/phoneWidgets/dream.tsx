import type { DreamNote } from '../dreamStore.mjs'
export function DreamWidget({note,open}:{note?:Pick<DreamNote,'monologue'|'summary'>;open:()=>void}){
  return <button type="button" className="phone-widget phone-dream" onClick={open}>
    <strong>夜梦回响</strong>
    {note ? <><span>{note.monologue}</span><small>{note.summary}</small></> : <small>还没有梦记</small>}
  </button>
}
