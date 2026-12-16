import {IconCheck,IconClose,IconCopy,IconEdit,IconInfo,IconPhoto,IconRefresh,IconTrash,IconVolume} from './icons'

type Click=()=>void
export function MessageActionBar({close,album,edit,copy,select,speak,remove,regenerate,info,busy}:{
  close:Click;album?:Click;edit?:Click;copy?:Click;select?:Click;speak?:Click;remove?:Click;regenerate?:Click;info?:Click;busy?:boolean
}){
  return <div className="qj-message-actions qj-message-icon-actions" role="group" aria-label="消息操作">
    {album&&<button data-icon-action="" type="button" className="qj-message-album-action" aria-label="存入私人相册" title="存入相册" onClick={album}><IconPhoto size={16}/><span>存入相册</span></button>}
    {edit&&<button data-icon-action="" type="button" aria-label="编辑消息" title="编辑" onClick={edit}><IconEdit size={16}/></button>}
    {copy&&<button data-icon-action="" type="button" aria-label="复制消息" title="复制" onClick={copy}><IconCopy size={16}/></button>}
    {select&&<button data-icon-action="" type="button" aria-label="多选消息" title="多选" onClick={select}><IconCheck size={16}/></button>}
    {speak&&<button data-icon-action="" type="button" aria-label="播放语音" title="播放语音" onClick={speak}><IconVolume size={16}/></button>}
    {remove&&<button data-icon-action="" type="button" className="is-danger" aria-label="删除消息" title="删除" onClick={remove}><IconTrash size={16}/></button>}
    {regenerate&&<button data-icon-action="" type="button" aria-label="重新生成" title="重新生成" disabled={busy} onClick={regenerate}><IconRefresh size={16}/></button>}
    {info&&<button data-icon-action="" type="button" aria-label="消息详情" title="详情" onClick={info}><IconInfo size={16}/></button>}
    <button data-icon-action="" type="button" aria-label="关闭操作" title="关闭" onClick={close}><IconClose size={16}/></button>
  </div>
}
