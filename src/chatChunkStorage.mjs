import {isPrivateMemory} from './memoryPrivacy.mjs'
import {historyTokens} from './historyIndex.mjs'
import {circleRowContextText} from './circleAttachments.mjs'
import {assetIdsOfMessages} from './attachmentRefs.mjs'
import {yieldToMain,msSinceInteraction} from './perfYield.mjs'
// Chat storage v3. Both generations still have independent physical records;
// immutable logical revisions let each rotating slot write only the chunks it
// has not yet received. A manifest and the affected chunks commit atomically.
// Backups and consumers continue to see the original logical chat shape.
export const CHAT_HOT_DAYS=7
const CHUNK_SIZE=64, DAY=86400000
const isObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value)
const prefix=slot=>'chat-chunk:'+slot+':'
const keyOf=(slot,owner,conversation,index)=>prefix(slot)+JSON.stringify([owner,conversation,index])
const revision=()=>globalThis.crypto.randomUUID()
const groupSlot=slot=>slot.startsWith('group.')
const isArchive=row=>row?.format==='qijian-chat-chunks-v4'
const isManifest=row=>row?.format==='qijian-chat-chunks-v3'||isArchive(row)
const coldKey=(slot,owner,id,segment)=>prefix(slot)+JSON.stringify(['archive',owner,id,segment])
const timeOf=m=>Date.parse(m?.at||m?.createdAt||'')
const monthOf=m=>{const d=new Date(timeOf(m));return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')}
function coldEligible(m,cutoff){return typeof m?.id==='string'&&!!m.id&&Number.isFinite(timeOf(m))&&timeOf(m)<cutoff&&!m.pending&&!m.streaming}
function checksum(messages){const raw=JSON.stringify(messages);let h=2166136261;for(let i=0;i<raw.length;i++){h=Math.imul(h^raw.charCodeAt(i),16777619)}return (h>>>0).toString(36)+':'+raw.length}
function indexChecksum(ref){return checksum([ref.segment,ref.month,ref.rev,ref.count,ref.sum,ref.ids,ref.from,ref.to,ref.receipts,ref.bloom,ref.uiBloom,ref.assetIds,ref.privateIds])}
function validChunk(value,ref){return value?.rev===ref.rev&&Array.isArray(value.messages)&&value.messages.length===ref.count&&(!ref.sum||checksum(value.messages)===ref.sum)&&
  (!ref.cold||value.messages.every((m,i)=>m.id===ref.ids[i]))}
// Persistent derived Bloom directory: candidate skipping only, never the
// final authority. Every candidate is verified from the source chunk then run
// through the existing history worker privacy/ranking filters. No raw text
// duplicate and no false negatives for the same tokenization.
const BLOOM_WORDS=128, BLOOM_BITS=BLOOM_WORDS*32
function tokenBits(t){let a=2166136261,b=5381;for(let i=0;i<t.length;i++){a=Math.imul(a^t.charCodeAt(i),16777619);b=Math.imul(b,33)^t.charCodeAt(i)}return [(a>>>0)%BLOOM_BITS,(b>>>0)%BLOOM_BITS]}
function makeBloom(messages,group){
  const words=Array(BLOOM_WORDS).fill(0)
  for(const m of messages){
    const content=group?('【群聊·'+(m.authorName||'助手')+'】'+circleRowContextText(m)):m.content
    for(const t of historyTokens(content))for(const bit of tokenBits(t))words[bit>>>5]|=1<<(bit&31)
  }
  return words
}
const bloomMayMatch=(ref,terms)=>!ref.bloom||ref.bloom.length!==BLOOM_WORDS||terms.some(t=>tokenBits(t).every(bit=>(ref.bloom[bit>>>5]&(1<<(bit&31)))!==0))
// Separate literal substring bloom for owner-initiated chat search/quotes;
// unlike the semantic tokenizer this includes short words and quote text.
function uiTerms(raw){
  const text=String(raw||'').toLowerCase(),out=new Set()
  for(let i=0;i<text.length;i++){out.add(text[i]);if(i+1<text.length)out.add(text.slice(i,i+2))}
  return out
}
function makeUiBloom(messages,group){
  const words=Array(BLOOM_WORDS).fill(0)
  for(const m of messages)for(const t of uiTerms((group?m.text:m.content)+' '+(m.quote?.private?'':m.quote?.text||'')))for(const bit of tokenBits(t))words[bit>>>5]|=1<<(bit&31)
  return words
}
function uiMayMatch(ref,query){
  if(!ref.uiBloom||ref.uiBloom.length!==BLOOM_WORDS)return true
  const terms=String(query||'').toLowerCase().trim().split(/\s+/).filter(Boolean)
  return terms.every(term=>[...uiTerms(term)].every(t=>tokenBits(t).every(bit=>(ref.uiBloom[bit>>>5]&(1<<(bit&31)))!==0)))
}
function assertQuietFreeze(freeze){
  if(freeze&&typeof document!=='undefined'&&(document.hidden||msSinceInteraction()<8000))
    throw Object.assign(Error('交互中，冻结已暂缓'),{code:'CHAT_FREEZE_INTERRUPTED'})
}
const refsOf=manifest=>isManifest(manifest)&&Array.isArray(manifest.streams)
  ?manifest.streams.flatMap(stream=>Array.isArray(stream?.refs)?stream.refs:[]):[]
const sameChunk=(a,b,start,end)=>!!a&&!!b&&end-start===Math.min(CHUNK_SIZE,b.length-start)&&
  (a===b||(()=>{for(let i=start;i<end;i++)if(a[i]!==b[i])return false;return true})())
function logicalStreams(row,slot){
  if(groupSlot(slot)){
    const {messages,...meta}=row
    return [{owner:'',id:row.id,meta,messages}]
  }
  return Object.entries(row.conversations).flatMap(([owner,list])=>{
    const occurrences=new Map()
    return list.map(c=>{
      const {messages,...meta}=c,index=occurrences.get(c.id)||0
      occurrences.set(c.id,index+1)
      return {owner,id:JSON.stringify([c.id,index]),meta,messages:messages||[],hasMessages:Object.hasOwn(c,'messages')}
    })
  })
}
function streamKey(owner,id){return JSON.stringify([owner,id])}
function mapStreams(streams){return new Map(streams.map(item=>[streamKey(item.owner,item.id),item]))}
function slotManifestShape(row,slot){
  if(!isManifest(row)||!Number.isSafeInteger(row.generation)||row.generation<1||
      !Array.isArray(row.streams)||(groupSlot(slot)?row.streams.length!==1:!isObject(row.activeConversationIds)||!Array.isArray(row.owners)))return false
  const seenKeys=new Set(),seenStreams=new Set()
  for(const s of row.streams){
    if(!isObject(s)||typeof s.owner!=='string'||typeof s.id!=='string'||!isObject(s.meta)||
      !Array.isArray(s.refs)||!Number.isSafeInteger(s.length)||s.length<0)return false
    const stream=streamKey(s.owner,s.id)
    if(seenStreams.has(stream))return false
    seenStreams.add(stream)
    let count=0,hotIndex=0,hasHot=false
    for(const ref of s.refs){
      if(!isObject(ref)||typeof ref.rev!=='string'||!Number.isInteger(ref.count)||ref.count<1||ref.count>CHUNK_SIZE||seenKeys.has(ref.key))return false
      if(ref.cold){
        if(!isArchive(row)||hasHot||typeof ref.segment!=='string'||ref.key!==coldKey(slot,s.owner,s.id,ref.segment)||
          !/^\d{4}-\d{2}$/.test(ref.month||'')||!Array.isArray(ref.ids)||ref.ids.length!==ref.count||
          ref.ids.some(id=>typeof id!=='string'||!id)||typeof ref.sum!=='string'||ref.indexSum!==indexChecksum(ref))return false
      }else{
        hasHot=true
        if(ref.key!==keyOf(slot,s.owner,s.id,hotIndex++))return false
        if(!isArchive(row)&&ref.count!==Math.min(CHUNK_SIZE,s.length-count))return false
      }
      count+=ref.count;seenKeys.add(ref.key)
    }
    if(count!==s.length||(!isArchive(row)&&s.refs.length!==Math.ceil(s.length/CHUNK_SIZE)))return false
  }
  return true
}
async function getRaw(db,key){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('snapshots','readonly'),req=tx.objectStore('snapshots').get(key)
    tx.oncomplete=()=>resolve(req.result)
    tx.onabort=()=>reject(tx.error||Error('聊天数据库读取失败'))
  })
}
// Reuse one readonly IndexedDB transaction per bounded batch instead of one
// transaction (and scheduler wake-up) for every 64 original messages.
// Integrity checks stay per segment; the ordered result is only returned
// after all requests in that transaction succeed.
function readValidatedBatch(db,batch,errorMessage){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction('snapshots','readonly'),table=tx.objectStore('snapshots'),values=[]
    let failure
    for(const [i,ref] of batch.entries()){
      const req=table.get(ref.key)
      req.onsuccess=()=>{
        const value=req.result
        if(!validChunk(value,ref))failure ||= Error(errorMessage)
        else values[i]=value.messages
      }
    }
    tx.oncomplete=()=>failure?reject(failure):resolve(values)
    tx.onabort=()=>reject(tx.error||Error('聊天分片读取失败'))
  })
}
function* readBatches(refs){
  let batch=[],chars=0
  for(const ref of refs){
    // The checksum carries the original JSON length. Large attachment rows
    // must not inflate a single main-thread validation task.
    const size=Number(String(ref.sum||'').split(':')[1])||0
    if(batch.length&&(batch.length>=16||chars+size>512000)){
      yield batch;batch=[];chars=0
    }
    batch.push(ref);chars+=size
  }
  if(batch.length)yield batch
}
async function readChunkManifest(db,slot,row,{hotOnly=false}={}){
  if(!slotManifestShape(row,slot))throw Error('聊天分片目录损坏')
  const refs=refsOf(row).filter(ref=>!hotOnly||!ref.cold),chunks=new Map()
  for(const batch of readBatches(refs)){
    const values=await readValidatedBatch(db,batch,'聊天分片缺失或损坏')
    for(let i=0;i<batch.length;i++)chunks.set(batch[i].key,values[i])
  }
  if(groupSlot(slot)){
    const s=row.streams[0],messages=s.refs.filter(ref=>!hotOnly||!ref.cold).flatMap(ref=>chunks.get(ref.key))
    return {...s.meta,version:2,generation:row.generation,messages}
  }
  const conversations=Object.fromEntries(row.owners.map(owner=>[owner,[]]))
  for(const s of row.streams){
    if(!Object.hasOwn(conversations,s.owner))throw Error('聊天分片助手目录损坏')
    const messages=s.refs.filter(ref=>!hotOnly||!ref.cold).flatMap(ref=>chunks.get(ref.key))
    conversations[s.owner].push({...s.meta,...(s.hasMessages===false?{}:{messages})})
  }
  return {version:2,generation:row.generation,conversations,activeConversationIds:row.activeConversationIds}
}
export function createChatChunkStorage(openDb){
  const slots=new Map()
  function reset(){slots.clear()}
  function invalidate(slot){slots.delete(slot)}
  function invalidateHot(slot){const state=slots.get(slot);if(state){state.verified=false;state.hotInvalid=true}}
  async function raw(slot){
    const row=await getRaw(await openDb(),slot)
    // Metadata is cheap for v3; legacy full generation remains readable.
    slots.set(slot,{manifest:row,verified:false})
    return row
  }
  async function decode(slot,row,{hotOnly=false}={}){
    if(!isManifest(row))return row
    const result=await readChunkManifest(await openDb(),slot,row,{hotOnly})
    slots.set(slot,{manifest:row,verified:!hotOnly||!isArchive(row)})
    return result
  }
  function manifest(slot){return slots.get(slot)?.manifest}
  function stream(slot,owner,id){
    const m=manifest(slot)
    if(!isArchive(m))return undefined
    return m.streams.find(s=>s.owner===owner&&(groupSlot(slot)?s.id===id:s.id===JSON.stringify([id,0])))
  }
  async function readFrozen(slot,owner,id,{start=0,count=40,messageId}={}){
    const s=stream(slot,owner,id)
    if(!s)return {rows:[],start:0,total:0}
    const refs=s.refs.filter(r=>r.cold),total=refs.reduce((n,r)=>n+r.count,0)
    if(messageId){
      let offset=0,found=false
      for(const ref of refs){
        const at=ref.ids.indexOf(messageId)
        if(at>=0){start=Math.max(0,offset+at-Math.floor(count/2));found=true;break}
        offset+=ref.count
      }
      if(!found)return {rows:[],start:0,total}
    }
    start=Math.min(total,Math.max(0,Math.trunc(start)||0));count=Math.min(120,Math.max(1,Math.trunc(count)||40))
    let off=0;const result=[],db=await openDb()
    for(const ref of refs){
      if(off+ref.count>start&&off<start+count){
        const row=await getRaw(db,ref.key)
        if(!validChunk(row,ref))throw Error('冻结聊天包缺失或损坏')
        result.push(...row.messages.slice(Math.max(0,start-off),Math.min(ref.count,start+count-off)))
      }
      off+=ref.count
    }
    return {rows:result,start,total}
  }
  async function candidates(slot,{owners,terms=[],range,rangeOnly=false,refs=[],all=false,substringQuery,assetId,signal}={}){
    const m=manifest(slot)
    if(!isArchive(m))return []
    const result=[],db=await openDb()
    for(const s of m.streams){
      if(owners&&!owners.includes(s.owner))continue
      const sessionId=groupSlot(slot)?s.id:JSON.parse(s.id)[0]
      const rows=[],matches=[]
      for(const ref of s.refs){
        if(!ref.cold)continue
        signal?.throwIfAborted()
        const anchored=refs.some(r=>(r.sessionId===sessionId||groupSlot(slot)&&String(r.sessionId||'').startsWith('circle:'))&&ref.ids.includes(r.refId))
        const dateHit=range&&ref.to>=range.from&&ref.from<range.to
        const literal=substringQuery&&uiMayMatch(ref,substringQuery)
        const asset=assetId&&(!ref.assetIds||ref.assetIds.includes(assetId))
        const keyword=(!range||dateHit)&&((rangeOnly||!terms.length)&&dateHit||terms.length&&bloomMayMatch(ref,terms))
        if(!all&&!anchored&&!literal&&!asset&&!keyword)continue
        matches.push(ref)
      }
      const literalTerms=substringQuery?String(substringQuery).toLowerCase().trim().split(/\s+/).filter(Boolean):null
      for(const batch of readBatches(matches)){
        signal?.throwIfAborted()
        const values=await readValidatedBatch(db,batch,'冻结聊天包缺失或损坏')
        signal?.throwIfAborted()
        for(const messages of values){
          // 界面子串搜索（240）：候选段解码后只留真命中行。常用词
          // 布隆几乎全命中，旧实现把整库冷行都攒进内存再克隆进
          // worker，大库直接卡死/OOM 白屏重启。
          if(literalTerms?.length){
            for(const m of messages){
              const text=((groupSlot(slot)?m?.text:m?.content)||'')+' '+(m?.quote?.private?'':m?.quote?.text||'')
              const lower=text.toLowerCase()
              if(literalTerms.every(term=>lower.includes(term)))rows.push(m)
            }
          }else rows.push(...messages)
        }
        if(literalTerms?.length)await yieldToMain()
        // IndexedDB transaction completion already yields the event loop;
        // an additional timer for each segment dominates large recall time.
      }
      if(rows.length)result.push({owner:s.owner,meta:s.meta,id:sessionId,messages:rows})
    }
    return result
  }
  // Query-scoped reuse is allowed only when the logical, ordered frozen
  // directory is identical. A rotation changes physical keys; segment
  // revisions/checksums and all search-relevant metadata remain authoritative.
  // Do not include updatedAt (ordinary hot appends), nor outer group generation.
  function coldVersion(slot,owners){
    const m=manifest(slot)
    if(!isArchive(m))return []
    return m.streams.filter(s=>!owners||owners.includes(s.owner)).flatMap(s=>{
      const refs=s.refs.filter(r=>r.cold)
      if(!refs.length)return []
      const {updatedAt,...meta}=s.meta
      if(groupSlot(slot)){delete meta.generation;delete meta.version}
      return [{owner:s.owner,id:s.id,meta,refs:refs.map(r=>[r.segment,r.rev,r.sum,r.indexSum,r.count])}]
    })
  }
  function coldCount(slot,owner,id){return stream(slot,owner,id)?.refs.filter(r=>r.cold).reduce((n,r)=>n+r.count,0)||0}
  function hasFrozenId(slot,owner,id,messageId){return !!stream(slot,owner,id)?.refs.some(r=>r.cold&&r.ids.includes(messageId))}
  function hasFrozenPrivateSource(slot,owner,id,ids=[]){
    const s=stream(slot,owner,id)
    if(!s)return false
    if(isPrivateMemory(s.meta))return true
    const refs=s.refs.filter(r=>r.cold), privateRefs=refs.filter(r=>r.privateIds?.length)
    if(!privateRefs.length)return false
    if(!ids.length)return true
    if(ids.length===1)return privateRefs.some(ref=>ref.privateIds.includes(ids[0]))
    const indexed=new Map();let offset=0
    for(const ref of refs){for(let i=0;i<ref.ids.length;i++)if(ids.includes(ref.ids[i]))indexed.set(ref.ids[i],offset+i);offset+=ref.count}
    if(!indexed.size)return false
    const positions=[...indexed.values()],from=Math.min(...positions),to=indexed.size<ids.length?Infinity:Math.max(...positions)
    offset=0
    for(const ref of refs){if(ref.privateIds?.some(id=>{const at=offset+ref.ids.indexOf(id);return at>=from&&at<=to}))return true;offset+=ref.count}
    return false
  }
  function hasFrozenReceipt(slot,owner,taskRunId){return !!manifest(slot)?.streams?.some(s=>s.owner===owner&&s.refs.some(r=>r.cold&&r.receipts?.includes(taskRunId)))}
  async function complete(slot){
    const m=manifest(slot)
    if(!isArchive(m))return undefined
    return readChunkManifest(await openDb(),slot,m)
  }
  async function write(slot,row,priorSlot,priorRow,{complete=false,freeze:freezeNow=false,interruptible=false,now=Date.now()}={}){
    const db=await openDb(),cutoff=now-CHAT_HOT_DAYS*DAY
    const latest=slots.get(priorSlot)?.manifest
    const priorStreams=mapStreams(priorRow?logicalStreams(priorRow,slot):[])
    const priorMeta=mapStreams(isManifest(latest)?latest.streams:[])
    const target=slots.get(slot)
    const targetMeta=mapStreams((target?.verified&&isManifest(target.manifest)||slotManifestShape(target?.manifest,slot))?target.manifest.streams:[])
    const manifest={format:'qijian-chat-chunks-v3',version:3,generation:row.generation,
      ...(groupSlot(slot)?{}:{owners:Object.keys(row.conversations),activeConversationIds:row.activeConversationIds}),streams:[]}
    const projection=groupSlot(slot)?{...row,messages:[]}:{...row,conversations:Object.fromEntries(Object.keys(row.conversations).map(owner=>[owner,[]]))}
    let pruned=false
    const jobs=[],nextColdIds=new Map()
    for(const s of logicalStreams(row,slot)){
      const k=streamKey(s.owner,s.id),prior=priorStreams.get(k),priorRefs=priorMeta.get(k)?.refs||[],targetRefs=targetMeta.get(k)?.refs||[]
      const oldCold=complete?[]:priorRefs.filter(r=>r.cold)
      const targetByKey=new Map(targetRefs.map(r=>[r.key,r]))
      const archivedIds=complete?new Set():(slots.get(priorSlot)?.coldIds?.get(k)||new Set(oldCold.flatMap(r=>r.ids)))
      // Stale visible arrays from immediately before a successful freeze can
      // still contain frozen IDs. Compare/merge them into precisely their old
      // segment. Never interpret absence from a hot projection as deletion.
      const incomingArchived=new Map()
      for(const m of s.messages)if(archivedIds.has(m.id))incomingArchived.set(m.id,m)
      let hot=s.messages
      if(incomingArchived.size)hot=hot.filter(m=>!archivedIds.has(m.id))
      const refs=[]
      const queueCold=(ref,source,messages)=>{
        manifest.format='qijian-chat-chunks-v4';manifest.version=4
        refs.push(ref)
        const old=targetByKey.get(ref.key),same=old?.rev===ref.rev&&old?.sum===ref.sum&&old?.count===ref.count&&old?.indexSum===ref.indexSum
        // Two committed immutable directories describe the same segment.
        // On process restart verify the target key still exists without
        // cloning its old payload on every ordinary send. Actual cold reads,
        // backup and any required copy verify content and index checksums.
        if(!same||!target?.verified)jobs.push({ref,source,messages,existsOnly:!!same})
      }
      for(const ref of oldCold){
        const key=coldKey(slot,s.owner,s.id,ref.segment)
        let replacement={...ref,key},messages
        if(ref.ids.some(id=>incomingArchived.has(id))){
          const original=await getRaw(db,ref.key)
          if(!validChunk(original,ref))throw Error('冻结聊天包原文损坏，拒绝覆盖')
          const next=original.messages.map(m=>incomingArchived.get(m.id)||m)
          if(JSON.stringify(next)!==JSON.stringify(original.messages)){
            messages=next
            replacement={...replacement,rev:revision(),sum:checksum(next),from:Math.min(...next.map(timeOf)),to:Math.max(...next.map(timeOf)),
              receipts:next.map(m=>m.taskRunId).filter(Boolean),bloom:makeBloom(next,groupSlot(slot)),uiBloom:makeUiBloom(next,groupSlot(slot)),assetIds:[...assetIdsOfMessages(next,{includeBody:true})],privateIds:next.filter(isPrivateMemory).map(m=>m.id)}
            replacement.indexSum=indexChecksum(replacement)
          }
        }
        queueCold(replacement,ref,messages)
      }
      // Only a chronologically ordered prefix is eligible: malformed dates,
      // missing/duplicate IDs, or out-of-order imports stay in the live array
      // until they can be safely ordered; never reorder user history.
      const idCounts=new Map()
      if(freezeNow)for(let i=0;i<hot.length;i++){const m=hot[i];idCounts.set(m.id,(idCounts.get(m.id)||0)+1);if(freezeNow&&i>0&&i%2048===0){await yieldToMain();assertQuietFreeze(freezeNow||interruptible)}}
      let freeze=0
      while(freezeNow&&freeze<hot.length&&coldEligible(hot[freeze],cutoff)&&idCounts.get(hot[freeze].id)===1)freeze++
      if(freeze||incomingArchived.size)pruned=true
      for(let i=0;i<freeze;){
        const month=monthOf(hot[i]);let end=i+1
        while(end<freeze&&end-i<CHUNK_SIZE&&monthOf(hot[end])===month)end++
        const messages=hot.slice(i,end),segment=revision(),ref={
          key:coldKey(slot,s.owner,s.id,segment),segment,month,cold:true,rev:revision(),count:messages.length,
          ids:messages.map(m=>m.id),from:Math.min(...messages.map(timeOf)),to:Math.max(...messages.map(timeOf)),
          sum:checksum(messages),receipts:messages.map(m=>m.taskRunId).filter(Boolean),bloom:makeBloom(messages,groupSlot(slot)),uiBloom:makeUiBloom(messages,groupSlot(slot)),assetIds:[...assetIdsOfMessages(messages,{includeBody:true})],privateIds:messages.filter(isPrivateMemory).map(m=>m.id)
        }
        ref.indexSum=indexChecksum(ref)
        queueCold(ref,undefined,messages);i=end
        await yieldToMain();assertQuietFreeze(freezeNow||interruptible)
      }
      if(freeze){const ids=new Set(archivedIds);for(let i=0;i<freeze;i++)ids.add(hot[i].id);nextColdIds.set(k,ids)}
      else nextColdIds.set(k,archivedIds)
      hot=freeze?hot.slice(freeze):hot
      const priorHot=priorRefs.filter(r=>!r.cold)
      for(let start=0,i=0;start<hot.length;start+=CHUNK_SIZE,i++){
        const end=Math.min(start+CHUNK_SIZE,hot.length)
        const rev=!slots.get(priorSlot)?.hotInvalid&&priorHot[i]?.rev&&sameChunk(hot,prior?.messages,start,end)?priorHot[i].rev:revision()
        const key=keyOf(slot,s.owner,s.id,i),ref={key,rev,count:end-start}
        refs.push(ref)
        const reusable=targetByKey.get(key)?.rev===rev
        if(!reusable||!target?.verified)
          jobs.push({ref,messages:hot.slice(start,end),checkOnly:reusable})
      }
      manifest.streams.push({owner:s.owner,id:s.id,meta:s.meta,length:refs.reduce((n,r)=>n+r.count,0),refs,...(s.hasMessages===false?{hasMessages:false}:{})})
      if(groupSlot(slot))projection.messages=hot
      else projection.conversations[s.owner].push({...s.meta,...(s.hasMessages===false?{}:{messages:hot})})
    }
    // Independent physical generations: source frozen chunks not already
    // present at the target revision are copied one at a time inside the same
    // atomic rotation; a failed copy leaves the prior generation untouched.
    const keep=new Set(refsOf(manifest).map(ref=>ref.key))
    assertQuietFreeze(freezeNow||interruptible)
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('snapshots','readwrite'),table=tx.objectStore('snapshots')
      let error
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(error||tx.error||Error('聊天分片写入未完成'))
      let pos=0
      const fail=e=>{error=e;try{tx.abort()}catch{}}
      const guarded=fn=>()=>{try{fn()}catch(e){fail(e)}}
      const next=()=>{
        assertQuietFreeze(freezeNow||interruptible)
        if(pos>=jobs.length){
          if(target?.verified&&isManifest(target.manifest)){
            for(const ref of refsOf(target.manifest))if(!keep.has(ref.key))table.delete(ref.key)
            table.put(manifest,slot)
          }else{
            const cursor=table.openKeyCursor(IDBKeyRange.bound(prefix(slot),prefix(slot)+'\uffff'))
            cursor.onsuccess=guarded(()=>{
              const row=cursor.result
              if(row){if(!keep.has(row.primaryKey))table.delete(row.primaryKey);row.continue()}
              else table.put(manifest,slot)
            })
          }
          return
        }
        const job=jobs[pos++],ref=job.ref
        const equal=value=>validChunk(value,ref)&&(!job.messages||JSON.stringify(value.messages)===JSON.stringify(job.messages))
        const put=messages=>{
          const req=table.put({rev:ref.rev,messages},ref.key)
          req.onsuccess=guarded(()=>{
            const get=table.get(ref.key)
            get.onsuccess=guarded(()=>{if(!equal(get.result)||JSON.stringify(get.result.messages)!==JSON.stringify(messages))throw Error('聊天分片回读校验失败');next()})
          })
        }
        const copy=()=>{
          if(job.messages){put(job.messages);return}
          if(!job.source)throw Error('冻结聊天包源缺失')
          const get=table.get(job.source.key)
          get.onsuccess=guarded(()=>{if(!validChunk(get.result,job.source))throw Error('冻结聊天包源损坏，拒绝覆盖');put(get.result.messages)})
        }
        if(job.existsOnly){
          const count=table.count(ref.key)
          count.onsuccess=guarded(()=>{if(count.result===1)next();else copy()})
        }else if(job.checkOnly){
          const get=table.get(ref.key)
          get.onsuccess=guarded(()=>{if(equal(get.result))next();else copy()})
        }else copy()
      }
      guarded(next)()
    })
    slots.set(slot,{manifest,verified:true,coldIds:nextColdIds})
    // Without pruning keep original immutable refs: callers use identity to
    // avoid needless repeat saves. Metadata only never forces a new array.
    return pruned?projection:row
  }
  async function remove(slot){
    const db=await openDb()
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('snapshots','readwrite'),table=tx.objectStore('snapshots')
      tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error||Error('聊天分片删除失败'))
      table.delete(slot)
      const cursor=table.openKeyCursor(IDBKeyRange.bound(prefix(slot),prefix(slot)+'\uffff'))
      cursor.onsuccess=()=>{const row=cursor.result;if(row){table.delete(row.primaryKey);row.continue()}}
    })
    slots.delete(slot)
  }
  return {raw,decode,write,remove,reset,invalidate,invalidateHot,complete,manifest,readFrozen,candidates,coldVersion,coldCount,hasFrozenId,hasFrozenReceipt,hasFrozenPrivateSource}
}
