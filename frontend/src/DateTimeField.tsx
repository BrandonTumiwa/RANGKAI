import { useEffect, useId, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { hours, minutes } from './ClockField'
import { addDays, dateStamp, localDate } from './personalTime'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'

const dateText = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'medium' })
const dayLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'full' })
const monthLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', month: 'long', year: 'numeric' })
const weekdays = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min']
const dayDirections: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }

function monthDate(month: string, offset: number) {
  const date = new Date(dateStamp(month))
  date.setUTCMonth(date.getUTCMonth() + offset)
  return date.toISOString().slice(0, 10)
}

function TimeList({ label, options, value, onPick }: { label: string; options: string[]; value: string; onPick: (value: string) => void }) {
  return (
    <label className="block min-w-0 text-xs font-semibold text-slate-600">
      {label}
      <select size={4} value={value} onChange={event => onPick(event.target.value)}
        className="mt-1 block h-[6.75rem] w-full overflow-y-auto rounded-md border border-slate-200 bg-white p-1 text-center text-sm tabular-nums text-slate-900">
        {options.map(option => <option key={option} value={option} className="rounded py-1">{option}</option>)}
      </select>
    </label>
  )
}

export default function DateTimeField({ name, label, zone, onValueChange, initialValue = '' }: {
  name: string; label: string; zone: string; onValueChange?: () => void; initialValue?: string
}) {
  const id = useId()
  const button = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  const today = localDate(Date.now(), zone)
  const [value, setValue] = useState(initialValue)
  const [date, setDate] = useState(today)
  const [cursor, setCursor] = useState(today)
  const [hour, setHour] = useState('00')
  const [minute, setMinute] = useState('00')
  const [open, setOpen] = useState(false)
  const month = `${cursor.slice(0, 7)}-01`
  const offset = (new Date(dateStamp(month)).getUTCDay() + 6) % 7
  const days = new Date(dateStamp(addDays(monthDate(month, 1), -1))).getUTCDate()

  function position() {
    if (!button.current || !popup.current) return
    const bounds = button.current.getBoundingClientRect()
    const width = Math.min(320, document.documentElement.clientWidth - 24)
    const below = window.innerHeight - bounds.bottom
    const above = bounds.top
    const center = Math.max(below, above) < 495
    const useAbove = above > below
    Object.assign(popup.current.style, {
      width: `${width}px`, left: `${Math.max(12, Math.min(bounds.left, document.documentElement.clientWidth - width - 12))}px`,
      right: 'auto', top: center ? '50%' : useAbove ? 'auto' : `${bounds.bottom + 6}px`,
      bottom: !center && useAbove ? `${window.innerHeight - above + 6}px` : 'auto',
      transform: center ? 'translateY(-50%)' : 'none',
      maxHeight: `${(center ? window.innerHeight : Math.max(above, below)) - 24}px`,
    })
  }

  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [open])

  function prepare() {
    if (popup.current?.matches(':popover-open')) return
    const [chosenDate, time = '00:00'] = (value || today).split('T')
    setDate(chosenDate)
    setCursor(chosenDate)
    setHour(time.slice(0, 2))
    setMinute(time.slice(3, 5))
    position()
  }

  function shiftDay(event: KeyboardEvent<HTMLButtonElement>, day: string) {
    const change = dayDirections[event.key]
    if (change === undefined) return
    event.preventDefault()
    const next = addDays(day, change)
    setCursor(next)
    requestAnimationFrame(() => popup.current?.querySelector<HTMLElement>(`[data-date="${next}"]`)?.focus())
  }

  function finish(nextValue: string) {
    setValue(nextValue)
    if (nextValue !== value) onValueChange?.()
    popup.current?.hidePopover()
    button.current?.focus()
  }

  return (
    <div className="min-w-0">
      <label id={`${id}-label`} htmlFor={id} className="block text-sm font-semibold">{label}</label>
      <input type="hidden" name={name} value={value} />
      <button ref={button} type="button" id={id} popoverTarget={`${id}-picker`} onClick={prepare}
        aria-expanded={open} aria-haspopup="dialog" aria-controls={`${id}-picker`} aria-labelledby={`${id}-label ${id}-value`}
        className={`${inputClass} flex items-center justify-between gap-2 text-left`}>
        <span id={`${id}-value`} className={value ? 'tabular-nums' : 'text-slate-500'}>
          {value ? `${dateText.format(dateStamp(value.slice(0, 10)))}, ${value.slice(11)}` : 'Pilih tanggal dan jam'}
        </span>
        <span aria-hidden="true" className="text-slate-500">▾</span>
      </button>
      <div ref={popup} id={`${id}-picker`} popover="auto" role="dialog" aria-labelledby={`${id}-label`}
        onToggle={event => setOpen(event.newState === 'open')}
        className="fixed m-0 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3.5 text-slate-900 shadow-lg">
        <div className="flex items-center justify-between gap-2">
          <button type="button" aria-label="Bulan sebelumnya" onClick={() => setCursor(monthDate(month, -1))} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50">‹</button>
          <p className="text-sm font-semibold" aria-live="polite">{monthLabel.format(dateStamp(month))}</p>
          <button type="button" aria-label="Bulan berikutnya" onClick={() => setCursor(monthDate(month, 1))} className="rounded-md border border-slate-200 px-3 py-1.5 text-sm hover:bg-slate-50">›</button>
        </div>
        <div className="my-2 grid grid-cols-7 gap-0.5 text-center">
          {weekdays.map(day => <span key={day} className="py-1 text-xs font-semibold text-slate-500">{day}</span>)}
          {Array.from({ length: offset }, (_, index) => <span key={`gap-${index}`} />)}
          {Array.from({ length: days }, (_, index) => {
            const day = addDays(month, index)
            return (
              <button key={day} type="button" data-date={day} tabIndex={day === cursor ? 0 : -1}
                onKeyDown={event => shiftDay(event, day)}
                onClick={() => { setDate(day); setCursor(day) }}
                aria-label={dayLabel.format(dateStamp(day))} aria-pressed={date === day}
                className={`h-8 rounded-md text-sm ${date === day ? 'bg-indigo-600 font-semibold text-white' : 'hover:bg-indigo-50'}`}>
                {index + 1}
              </button>
            )
          })}
        </div>
        <div className="grid grid-cols-2 gap-2 border-t border-slate-100 pt-2">
          <TimeList label="Jam" value={hour} options={hours} onPick={setHour} />
          <TimeList label="Menit" value={minute} options={minutes} onPick={setMinute} />
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {value && <button type="button" onClick={() => finish('')} className={secondaryButton}>Kosongkan</button>}
          <button type="button" onClick={() => finish(`${date}T${hour}:${minute}`)} className={primaryButton}>Terapkan</button>
        </div>
      </div>
    </div>
  )
}
