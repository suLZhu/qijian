import {IconPhoto} from '../icons'
import {AlbumImage} from '../PhotoAlbum'
import type {AlbumPhoto} from '../albumStore.mjs'
export function AlbumWidget({row,open}:{row?:AlbumPhoto|null;open:()=>void}){
  return <button type="button" className="phone-widget phone-album-widget" onClick={open}>
    <strong>私人相册</strong>
    {row?<><AlbumImage row={row}/><small>{row.note||row.date}</small></>:<><IconPhoto size={20}/><small>还没有照片</small></>}
  </button>
}
