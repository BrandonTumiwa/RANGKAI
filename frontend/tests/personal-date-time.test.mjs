import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import ts from 'typescript'

const source = readFileSync(new URL('../src/personalTime.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
})
const { formInstant, formatClock, entriesForLocalDay, calendarEntryState, calendarDayTime, localDate } =
  await import(`data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`)
const wita = 'Asia/Makassar'

test('the two combined agenda fields retain zero minutes and produce UTC instants', () => {
  const fields = new FormData()
  fields.set('starts_at', '2026-12-15T14:00')
  fields.set('ends_at', '2026-12-15T15:00')
  assert.equal(formInstant(fields, 'starts_at', wita), '2026-12-15T06:00:00.000Z')
  assert.equal(formInstant(fields, 'ends_at', wita), '2026-12-15T07:00:00.000Z')
})

test('midnight is 00:00 on the selected WITA date', () => {
  const fields = new FormData()
  fields.set('starts_at', '2026-12-15T00:00')
  const saved = formInstant(fields, 'starts_at', wita)
  assert.equal(saved, '2026-12-14T16:00:00.000Z')
  assert.equal(formatClock(Date.parse(saved), wita), '00:00')
})

test('an empty field or ambiguous wall time does not yield an instant', () => {
  const fields = new FormData()
  fields.set('due_at', '')
  assert.equal(formInstant(fields, 'due_at', wita), null)
  fields.set('due_at', '2026-11-01T01:30')
  assert.equal(formInstant(fields, 'due_at', 'America/New_York'), null)
})

const friday = '2026-12-11'
const jakarta = 'Asia/Jakarta'
const event = (id, start, end) => ({ id, starts_at: start, ends_at: end })

test('Friday schedule retains both agenda entries and orders them before, during and after the evening event', () => {
  const morning = event('rapat', friday + 'T09:00+07:00', friday + 'T11:00+07:00')
  const evening = event('projek aol', friday + 'T19:00+07:00', friday + 'T21:00+07:00')
  const tomorrow = event('rapat besok', '2026-12-12T09:00+07:00', '2026-12-12T11:00+07:00')
  const schedule = entriesForLocalDay([tomorrow, evening, morning], friday, jakarta)
  assert.deepEqual(schedule.map(item => item.id), ['rapat', 'projek aol'])
  for (const [clock, expected] of [['18:00', 'Berikutnya'], ['20:00', 'Sedang berlangsung'], ['21:00', 'Sudah lewat']]) {
    const now = Date.parse(friday + 'T' + clock + '+07:00')
    assert.deepEqual(schedule.map(item => calendarEntryState(item, now)), ['Sudah lewat', expected])
  }
})

test('overnight sessions follow the local day and an end at midnight is exclusive', () => {
  const crossing = event('crossing', friday + 'T23:30+07:00', '2026-12-12T01:00+07:00')
  const midnightEnd = event('midnight', friday + 'T22:30+07:00', '2026-12-12T00:00+07:00')
  assert.deepEqual(entriesForLocalDay([crossing, midnightEnd], '2026-12-12', jakarta), [crossing])
  assert.equal(calendarDayTime(crossing, '2026-12-12', jakarta), '00:00–01:00')
  assert.equal(calendarDayTime(crossing, friday, jakarta), '23:30–00:00 (hari berikutnya)')
  assert.deepEqual(entriesForLocalDay([crossing], friday, wita), [])
  assert.equal(calendarDayTime(crossing, '2026-12-12', wita), '00:30–02:00')
  const instant = Date.parse(friday + 'T23:45+07:00')
  assert.equal(localDate(instant, jakarta), friday)
  assert.equal(localDate(instant, wita), '2026-12-12')
  assert.equal(calendarEntryState(crossing, instant), 'Sedang berlangsung')
})
