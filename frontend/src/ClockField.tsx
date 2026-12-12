import { useId, useRef, useState } from 'react'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'

const clockChoices = (count: number) => Array.from({ length: count }, (_, index) => String(index).padStart(2, '0'))
export const hours = clockChoices(24)
export const minutes = clockChoices(60)

export function formClock(fields: FormData, name: string) {
  const hour = fields.get(`${name}_hour`)
  const minute = fields.get(`${name}_minute`)
  if (typeof hour !== 'string' || typeof minute !== 'string' || !hours.includes(hour) || !minutes.includes(minute)) return null
  return `${hour}:${minute}`
}

type ClockFieldProps = {
  name: string
  label: string
  onCommit?: () => void
  errorId?: string
  value?: string | null
  onValueChange?: (value: string | null) => void
  clearable?: boolean
  missing?: boolean
}

export function ClockField({ name, label, onCommit, errorId, value: controlled, onValueChange, clearable, missing }: ClockFieldProps) {
  const id = useId()
  const popup = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [internal, setInternal] = useState('')
  const value = controlled === undefined ? internal : (controlled ?? '').slice(0, 5)
  const [hour, setHour] = useState('00')
  const [minute, setMinute] = useState('00')
  const [open, setOpen] = useState(false)

  function prepare() {
    const panel = popup.current
    if (!panel || !trigger.current || panel.matches(':popover-open')) return
    const [currentHour, currentMinute] = (value || '00:00').split(':')
    setHour(currentHour)
    setMinute(currentMinute)
    const bounds = trigger.current.getBoundingClientRect()
    const viewportWidth = document.documentElement.clientWidth
    const width = Math.min(232, viewportWidth - 24)
    const height = Math.min(256, window.innerHeight - 24)
    Object.assign(panel.style, {
      width: `${width}px`, maxHeight: `${height}px`, right: 'auto', bottom: 'auto',
      left: `${Math.max(12, Math.min(bounds.left, viewportWidth - width - 12))}px`,
      top: `${Math.max(12, Math.min(bounds.bottom + 6, window.innerHeight - height - 12))}px`,
    })
  }

  function commit(next: string | null) {
    if ((next ?? '') !== value) {
      if (controlled === undefined) setInternal(next ?? '')
      onValueChange?.(next)
      onCommit?.()
    }
    popup.current?.hidePopover()
    trigger.current?.focus()
  }

  const listClass = 'mt-1 block h-24 w-full overflow-y-auto rounded-md border border-slate-200 bg-white p-1 text-center text-sm tabular-nums'

  return (
    <div className="min-w-0">
      <span id={`${id}-label`} className="block text-sm font-semibold">{label}</span>
      <input type="hidden" name={`${name}_hour`} value={value.slice(0, 2)} />
      <input type="hidden" name={`${name}_minute`} value={value.slice(3)} />
      <button ref={trigger} type="button" popoverTarget={id} onClick={prepare} aria-haspopup="dialog" aria-expanded={open}
        data-clock-field={name} aria-invalid={Boolean(errorId || missing)} aria-describedby={errorId}
        aria-controls={id} aria-labelledby={`${id}-label ${id}-value`} className={`${inputClass} flex items-center justify-between text-left tabular-nums`}>
        <span id={`${id}-value`}>{value || 'Pilih jam'}</span><span aria-hidden="true">▾</span>
      </button>
      <div ref={popup} id={id} popover="auto" role="dialog" aria-labelledby={`${id}-label`} onToggle={event => setOpen(event.newState === 'open')}
        className="fixed m-0 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 text-slate-900 shadow-lg">
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs font-semibold">Jam
            <select size={4} value={hour} onChange={event => setHour(event.target.value)} className={listClass}>
              {hours.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
          <label className="text-xs font-semibold">Menit
            <select size={4} value={minute} onChange={event => setMinute(event.target.value)} className={listClass}>
              {minutes.map(option => <option key={option} value={option}>{option}</option>)}
            </select>
          </label>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          {clearable && value && <button type="button" onClick={() => commit(null)} className={secondaryButton}>Kosongkan</button>}
          <button type="button" onClick={() => commit(`${hour}:${minute}`)} className={primaryButton}>Terapkan</button>
        </div>
      </div>
    </div>
  )
}

