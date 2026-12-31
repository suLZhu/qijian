export function corridorRecordDate(record){
  for(const raw of [record.anchor?.at,record.source?.occurredAt,record.occurredAt,record.createdAt,record.updatedAt]){
    if((typeof raw!=='string'||!raw.trim())&&typeof raw!=='number')continue
    const date=new Date(typeof raw==='string'&&/^\d{4}-\d{2}-\d{2}$/u.test(raw)?raw+'T00:00:00':raw)
    if(Number.isFinite(date.getTime()))return date
  }
  return null
}
const normalize=value=>String(value??'').normalize('NFKC').toLocaleLowerCase('zh-CN')
const monthKey=date=>!date?'undated':String(date.getFullYear()).padStart(4,'0')+'-'+String(date.getMonth()+1).padStart(2,'0')

export function groupCorridorMemories(records,query=''){
  const words=normalize(query).trim().split(/\s+/u).filter(Boolean)
  const windows=new Map()
  for(const record of records){
    if(words.length){
      const text=normalize([record.title,record.summary,record.content,record.text,record.currentState,record.keywords,record.emotion?.primaryEmotion].filter(Boolean).join(' '))
      if(!words.every(word=>text.includes(word)))continue
    }
    const date=corridorRecordDate(record)
    const key=monthKey(date)
    if(!windows.has(key))windows.set(key,[])
    windows.get(key).push({record,at:date?.getTime()??0})
  }
  return Array.from(windows).sort(([a],[b])=>a==='undated'?1:b==='undated'?-1:b.localeCompare(a)).map(([key,rows])=>({
    key,label:key==='undated'?'日期未知':Number(key.slice(0,4))+' 年 '+Number(key.slice(5))+' 月',
    records:rows.sort((a,b)=>b.at-a.at).map(row=>row.record),
  }))
}

// The scene follows the month being visited, while lighting follows the local
// clock, not the date on the memory. Unknown dates use the current month.
export function corridorSceneFor(key,now=new Date()){
  const match=/^\d{4}-(0[1-9]|1[0-2])$/.exec(String(key||''))
  const month=match?Number(match[1]):now.getMonth()+1
  const seasons=['winter','winter','spring','spring','spring','summer','summer','summer','autumn','autumn','autumn','winter']
  const hour=now.getHours()
  return {month,season:seasons[month-1],night:hour>=18||hour<6}
}
