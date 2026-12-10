import type {ReactNode} from 'react'
import {IconEdit,IconSend,IconTrash} from './icons'

type Props={
  className?:string;name:string;owner?:string;trigger:string;state:ReactNode;detail?:string;
  enabled:boolean;locked?:boolean;noToggle?:boolean;noRun?:boolean;noEdit?:boolean;
  onToggle:(enabled:boolean)=>void;onRun?:()=>void;onEdit:()=>void;onDelete:()=>void;
  labelWithName?:boolean;children?:ReactNode;
}

export function WorkflowRecord({className='',name,owner,trigger,state,detail,enabled,locked,noToggle,noRun,noEdit,onToggle,onRun,onEdit,onDelete,labelWithName,children}:Props){
  const action=(label:string)=>labelWithName?label+' '+name:label
  return <article className={'workflow-record'+(className?' '+className:'')}>
    <header>
      <label className="workflow-check"><input type="checkbox" aria-label={'启用 '+name} checked={enabled} disabled={!!locked||!!noToggle} onChange={event=>onToggle(event.target.checked)}/></label>
      <b title={name}>{name}</b>{owner&&<span className="workflow-owner" title={owner}>{owner}</span>}
      <div className="workflow-record-actions">
        {onRun&&<button data-icon-action="" type="button" aria-label={action('立即运行')} title="立即运行" disabled={!!locked||!!noRun} onClick={onRun}><IconSend size={15}/></button>}
        <button data-icon-action="" type="button" aria-label={action('编辑')} title="编辑" disabled={!!locked||!!noEdit} onClick={onEdit}><IconEdit size={15}/></button>
        <button data-icon-action="" type="button" aria-label={action('删除')} title="删除" disabled={locked} onClick={onDelete}><IconTrash size={15}/></button>
      </div>
    </header>
    <p title={trigger}>{trigger}</p>
    <p className="workflow-state" title={detail}>{state}</p>
    {children}
  </article>
}
