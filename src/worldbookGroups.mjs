export function worldGroupName(raw) {
  return typeof raw==='string' ? raw.replace(/[\u0000-\u001f\u007f]/g,' ').replace(/\s+/g,' ').trim().slice(0,48) : ''
}

export function isWorldGroupMuted(entry) {
  return Boolean(worldGroupName(entry?.groupName) && entry?.groupMuted===true)
}

export function worldGroupFields(entries, name, fallbackMuted=false) {
  const groupName=worldGroupName(name)
  if(!groupName)return {groupName:undefined,groupMuted:undefined}
  const found=entries.find(e=>worldGroupName(e?.groupName)===groupName)
  return {groupName,groupMuted:(found?isWorldGroupMuted(found):fallbackMuted)||undefined}
}

export function setWorldGroupEnabled(entries, name, enabled) {
  const key=worldGroupName(name)
  return key ? entries.map(entry=>worldGroupName(entry.groupName)===key
    ? {...entry,groupMuted:enabled?undefined:true}:entry):entries
}

/** Only split explicit Markdown headings. Preserve leading text and do not split code fences. */
export function documentWorldbookSections(text, filename, detectHeadings) {
  const content=String(text??'').trim()
  const title=String(filename??'').replace(/\.[^.]+$/,'').trim()||'导入的文档'
  if(!detectHeadings)return [{title,content}]
  const groups=[]
  let label=title, lines=[], fence='', headerSeen=false
  const flush=()=>{
    const body=lines.join('\n').trim()
    if(body)groups.push({title:label,content:body})
    lines=[]
  }
  for(const line of content.split('\n')){
    const marker=line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if(marker){
      if(!fence)fence=marker[1]
      else if(marker[1][0]===fence[0]&&marker[1].length>=fence.length&&!marker[2].trim())fence=''
      lines.push(line)
      continue
    }
    const heading=!fence&&line.match(/^ {0,3}#{1,6}[ \t]+(.+?)\s*#*\s*$/)
    if(heading&&heading[1].trim()){
      // Keep headings without a following body in the next section's text.
      if(!lines.some(line=>line.trim())&&headerSeen){
        lines.push(label)
      }else flush()
      label=heading[1].trim()
      headerSeen=true
    }else lines.push(line)
  }
  if(headerSeen&&groups.length&&!lines.some(line=>line.trim())){
    groups[groups.length-1].content+='\n\n'+label
  }else flush()
  return groups.length>1&&groups.length<=100?groups:[{title,content}]
}
