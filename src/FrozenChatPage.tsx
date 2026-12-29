import {assetUrl} from './apiBase.mjs'
import {circleAttachments} from './circleAttachments.mjs'
import './FrozenChatPage.css'

export type FrozenPageData={rows:any[];start:number;total:number}
// A cold page is a bounded read-only view. It never gets merged into the hot
// composer/send array or written back by a React state effect.
export function FrozenChatPage({page,group=false,assistantName,older,newer,latest}:{page:FrozenPageData;group?:boolean;assistantName?:string;older:()=>void;newer:()=>void;latest:()=>void}){
  return <section className="qj-frozen-history" aria-label="冻结聊天包原文">
    <div className="qj-frozen-history-head"><span>冻结聊天包 · 原文只读</span><button className="qj-action" type="button" onClick={latest}>返回近期</button></div>
    <small>第 {page.start+1}–{page.start+page.rows.length} 条，共 {page.total} 条冻结记录</small>
    {page.start>0&&<button type="button" className="qj-history-more" onClick={older}>加载更早消息</button>}
    {page.rows.map((m,i)=><article key={m.id||i} data-message-id={m.id} className={'qj-frozen-message '+((group?m.authorId===null:m.role==='user')?'mine':'')}>
      <small>{group?m.authorName||'我':m.role==='user'?'我':assistantName||'助手'}　{m.at?new Date(m.at).toLocaleString():''}</small>
      {m.quote?.text&&<blockquote>{m.quote.text}</blockquote>}
      <div className="qj-frozen-text">{group?m.text:m.content}</div>
      {(group?circleAttachments(m):m.attachments||[]).map((a:any,j:number)=>{
        const ref=a.preview||a.dataUrl||(a.assetId?'/api/attachments/'+encodeURIComponent(a.assetId):'')
        if(a.type?.startsWith('image/')&&ref)return <img key={j} src={assetUrl(ref)} alt={a.name||'历史图片'} loading="lazy"/>
        if(a.type?.startsWith('audio/')&&ref)return <audio key={j} src={assetUrl(ref)} controls preload="none"/>
        return <small key={j}>{a.name||'附件'}{a.textContent?' · '+a.textContent:''}</small>
      })}
    </article>)}
    {page.start+page.rows.length<page.total?<button type="button" className="qj-history-more" onClick={newer}>加载更新消息</button>:<button type="button" className="qj-history-more" onClick={latest}>回到近7天</button>}
  </section>
}
