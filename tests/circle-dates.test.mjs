import test from 'node:test'
import assert from 'node:assert/strict'
import {circleDay,circleMonth,circleMonthDays} from '../src/circleDates.mjs'

test('the calendar uses local days and Monday-first columns including leap days',()=>{
  assert.equal(circleDay(new Date(2028,1,29,23,45)),'2028-02-29')
  const days=circleMonthDays(new Date(2028,1,29))
  assert.equal(days[0],null)
  assert.equal(days[1],'2028-02-01')
  assert.equal(days.at(-1),'2028-02-29')
  assert.equal(days.filter(Boolean).length,29)
})
test('paging months across December and January does not skip short months',()=>{
  assert.equal(circleDay(circleMonth(new Date(2026,11,31),1)),'2027-01-01')
  assert.equal(circleDay(circleMonth(new Date(2026,2,31),-1)),'2026-02-01')
  assert.equal(circleDay(circleMonth(new Date(2026,0,31),-1)),'2025-12-01')
})
