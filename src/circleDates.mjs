// Treat a calendar date as a local day, not a UTC timestamp.
export function circleDay(date = new Date()) {
  return [String(date.getFullYear()).padStart(4,'0'),date.getMonth()+1,date.getDate()].map(v=>String(v).padStart(2,'0')).join('-')
}

export function circleMonth(date,offset=0) {
  return new Date(date.getFullYear(),date.getMonth()+offset,1,12)
}

export function circleMonthDays(date) {
  const first=circleMonth(date)
  const count=new Date(first.getFullYear(),first.getMonth()+1,0,12).getDate()
  return [...Array((first.getDay()+6)%7).fill(null),...Array.from({length:count},(_,i)=>circleDay(new Date(first.getFullYear(),first.getMonth(),i+1,12)))]
}
