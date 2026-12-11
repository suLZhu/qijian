// Presentation only. Never change the stored occurrence, lifecycle or recall timestamps.
function calendarDate(raw) {
  if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(raw)) return null
  const prefix=raw.slice(0,10), utc=Date.parse(prefix+'T00:00:00Z')
  if (!Number.isFinite(utc) || new Date(utc).toISOString().slice(0,10)!==prefix) return null
  if (raw.length===10) return {day:prefix, order:utc}
  const order=Date.parse(raw)
  if (!Number.isFinite(order)) return null
  const date=new Date(order), pad=n=>String(n).padStart(2,'0')
  return {day:String(date.getFullYear()).padStart(4,'0')+'-'+pad(date.getMonth()+1)+'-'+pad(date.getDate()),order}
}

export function memoryDisplayDate(record) {
  for (const raw of [record.source?.occurredAt,record.occurredAt]) {
    const date=calendarDate(raw)
    if (date) return {...date,kind:'occurred'}
  }
  const date=calendarDate(record.createdAt)
  return date?{...date,kind:'created'}:null
}

export function groupMemoryRecordsByMonth(records) {
  const calendar=new Map(), undated=[]
  for (const record of records) {
    const date=memoryDisplayDate(record)
    if (!date) {undated.push(record);continue}
    const month=date.day.slice(0,7)
    if (!calendar.has(month)) calendar.set(month,[])
    calendar.get(month).push({record,order:date.order,day:date.day})
  }
  const years=new Map()
  for (const month of [...calendar.keys()].sort().reverse()) {
    const year=month.slice(0,4)
    const rows=calendar.get(month)
      .sort((a,b)=>b.day.localeCompare(a.day)||b.order-a.order).map(row=>row.record)
    if (!years.has(year)) years.set(year,{year,count:0,months:[]})
    const group=years.get(year)
    group.count+=rows.length
    group.months.push({month,records:rows})
  }
  return {years:[...years.values()],undated}
}
