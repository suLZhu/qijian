// Chat storage v3. Both generations still have independent physical records;
// immutable logical revisions let each rotating slot write only the chunks it
// has not yet received. A manifest and the affected chunks commit atomically.
// Backups and consumers continue to see the original logical chat shape.
const CHUNK_SIZE=64
const isObject=value=>!!value&&typeof value==='object'&&!Array.isArray(value)
const prefix=slot=>'chat-chunk:'+slot+':'
const keyOf=(slot,owner,conversation,index)=>prefix(slot)+JSON.stringify([owner,conversation,index])
const revision=()=>globalThis.crypto.randomUUID()
const groupSlot=slot=>slot.startsWith('group.')
const isManifest=row=>row?.format==='qijian-chat-chunks-v3'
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
      !Array.isArray(s.refs)||!Number.isSafeInteger(s.length)||s.length<0||s.refs.length!==Math.ceil(s.length/CHUNK_SIZE))return false
    const stream=streamKey(s.owner,s.id)
    if(seenStreams.has(stream))return false
    seenStreams.add(stream)
    for(const [i,ref] of s.refs.entries()){
      if(!isObject(ref)||ref.key!==keyOf(slot,s.owner,s.id,i)||typeof ref.rev!=='string'||
        ref.count!==Math.min(CHUNK_SIZE,s.length-i*CHUNK_SIZE)||seenKeys.has(ref.key))return false
      seenKeys.add(ref.key)
    }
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
async function readChunkManifest(db,slot,row){
  if(!slotManifestShape(row,slot))throw Error('聊天分片目录损坏')
  const refs=refsOf(row),chunks=new Map()
  // Bound each clone batch; release the event loop between batches.
  for(let i=0;i<refs.length;i+=16){
    const batch=refs.slice(i,i+16)
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('snapshots','readonly'),table=tx.objectStore('snapshots')
      let failure
      for(const ref of batch){
        const req=table.get(ref.key)
        req.onsuccess=()=>{
          const value=req.result
          if(value?.rev!==ref.rev||!Array.isArray(value.messages)||value.messages.length!==ref.count)
            failure ||= Error('聊天分片缺失或损坏')
          else chunks.set(ref.key,value.messages)
        }
      }
      tx.oncomplete=()=>failure?reject(failure):resolve()
      tx.onabort=()=>reject(tx.error||Error('聊天分片读取失败'))
    })
  }
  if(groupSlot(slot)){
    const s=row.streams[0],messages=s.refs.flatMap(ref=>chunks.get(ref.key))
    return {...s.meta,version:2,generation:row.generation,messages}
  }
  const conversations=Object.fromEntries(row.owners.map(owner=>[owner,[]]))
  for(const s of row.streams){
    if(!Object.hasOwn(conversations,s.owner))throw Error('聊天分片助手目录损坏')
    const messages=s.refs.flatMap(ref=>chunks.get(ref.key))
    conversations[s.owner].push({...s.meta,...(s.hasMessages===false?{}:{messages})})
  }
  return {version:2,generation:row.generation,conversations,activeConversationIds:row.activeConversationIds}
}
export function createChatChunkStorage(openDb){
  const slots=new Map()
  function reset(){slots.clear()}
  function invalidate(slot){slots.delete(slot)}
  async function raw(slot){
    const row=await getRaw(await openDb(),slot)
    // Metadata is cheap for v3; legacy full generation remains readable.
    slots.set(slot,{manifest:row,verified:false})
    return row
  }
  async function decode(slot,row){
    if(!isManifest(row))return row
    const result=await readChunkManifest(await openDb(),slot,row)
    slots.set(slot,{manifest:row,verified:true})
    return result
  }
  async function write(slot,row,priorSlot,priorRow){
    const db=await openDb()
    const latest=slots.get(priorSlot)?.manifest
    const priorStreams=mapStreams(priorRow?logicalStreams(priorRow,slot):[])
    const priorMeta=mapStreams(isManifest(latest)?latest.streams:[])
    const target=slots.get(slot)
    const targetMeta=mapStreams(slotManifestShape(target?.manifest,slot)?target.manifest.streams:[])
    const manifest={format:'qijian-chat-chunks-v3',version:3,generation:row.generation,
      ...(groupSlot(slot)?{}:{owners:Object.keys(row.conversations),activeConversationIds:row.activeConversationIds}),streams:[]}
    const jobs=[]
    for(const s of logicalStreams(row,slot)){
      const k=streamKey(s.owner,s.id),prior=priorStreams.get(k),priorRefs=priorMeta.get(k)?.refs||[],targetRefs=targetMeta.get(k)?.refs||[]
      const refs=[]
      for(let start=0,i=0;start<s.messages.length;start+=CHUNK_SIZE,i++){
        const end=Math.min(start+CHUNK_SIZE,s.messages.length)
        const rev=priorRefs[i]?.rev&&sameChunk(s.messages,prior?.messages,start,end)?priorRefs[i].rev:revision()
        const key=keyOf(slot,s.owner,s.id,i),ref={key,rev,count:end-start}
        refs.push(ref)
        const reusable=targetRefs[i]?.rev===rev&&targetRefs[i]?.key===key
        if(!reusable||!target?.verified)
          jobs.push({key,rev,messages:s.messages.slice(start,end),checkOnly:reusable})
      }
      manifest.streams.push({owner:s.owner,id:s.id,meta:s.meta,length:s.messages.length,refs,...(s.hasMessages===false?{hasMessages:false}:{})})
    }
    // Empty lists remain explicitly in the owner directory. Cleanup scans only
    // this physical slot, never touches the other confirmed generation.
    const keep=new Set(refsOf(manifest).map(ref=>ref.key))
    const verify=!target?.verified
    await new Promise((resolve,reject)=>{
      const tx=db.transaction('snapshots','readwrite'),table=tx.objectStore('snapshots')
      let error
      tx.oncomplete=()=>resolve()
      tx.onabort=()=>reject(error||tx.error||Error('聊天分片写入未完成'))
      let pos=0
      const fail=e=>{error=e;try{tx.abort()}catch{}}
      const guarded=fn=>()=>{try{fn()}catch(e){fail(e)}}
      const next=()=>{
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
        // Request callbacks yield between bounded chunks without closing the
        // transaction. First writes read back each chunk before its commit.
        const job=jobs[pos++]
        const equal=value=>value?.rev===job.rev&&JSON.stringify(value.messages)===JSON.stringify(job.messages)
        const put=()=>{
          const req=table.put({rev:job.rev,messages:job.messages},job.key)
          req.onsuccess=guarded(()=>{
            if(!verify){next();return}
            const get=table.get(job.key)
            get.onsuccess=guarded(()=>{if(!equal(get.result))throw Error('聊天分片回读校验失败');next()})
          })
        }
        // On first rotation after a restart the other manifest has not
        // been decoded. Verify existing same-revision bytes, re-write only
        // missing/corrupt/changed chunks; never trust a stale descriptor.
        if(job.checkOnly){
          const get=table.get(job.key)
          get.onsuccess=guarded(()=>{if(equal(get.result))next();else put()})
        }else put()
      }
      guarded(next)()
    })
    slots.set(slot,{manifest,verified:true})
    return row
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
  return {raw,decode,write,remove,reset,invalidate}
}
