import test from 'node:test'
import assert from 'node:assert/strict'
import {memoryDisplayDate,groupMemoryRecordsByMonth} from '../src/memoryCalendarView.mjs'

test('月份使用事件日期，再用建立日期，不受最近修订或召回影响',()=>{
 const date=memoryDisplayDate({source:{occurredAt:'2026-12-31'},occurredAt:'2027-02-03',createdAt:'2027-04-06',updatedAt:'2027-08-01'})
 assert.equal(date.day,'2026-12-31')
 assert.equal(date.kind,'occurred')
 assert.equal(memoryDisplayDate({occurredAt:'2027-02-30',createdAt:'2027-01-02'}).kind,'created')
 assert.equal(memoryDisplayDate({updatedAt:'2027-04-01'}),null)
})
test('跨年按年月和事件倒序分组，未知日期不丢，不更改或重排原记录',()=>{
 const rows=[
  {id:'old-month',occurredAt:'2026-11-08',updatedAt:'2027-02-03'},
  {id:'unknown',updatedAt:'2027-02-03'},
  {id:'old-early',occurredAt:'2026-12-01',lifecycle:'candidate'},
  {id:'old-late',occurredAt:'2026-12-31',lifecycle:'archived'},
  {id:'new',createdAt:'2027-01-01',lifecycle:'active'},
 ].map(Object.freeze)
 const result=groupMemoryRecordsByMonth(Object.freeze(rows))
 assert.deepEqual(result.years.map(y=>[y.year,y.count,y.months.map(m=>[m.month,m.records.map(r=>r.id)])]),[
  ['2027',1,[['2027-01',['new']]]],['2026',3,[['2026-12',['old-late','old-early']],['2026-11',['old-month']]]],
 ])
 assert.equal(result.undated[0],rows[1])
 assert.equal(result.years[1].months[0].records[0],rows[3])
})
