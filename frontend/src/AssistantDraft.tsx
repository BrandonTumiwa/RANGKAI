import { useId, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { ClockField } from './ClockField'
import { inputClass, primaryButton, priorities, secondaryButton } from './personalStyles'
import type { Priority } from './personalStyles'
import { dateStamp, formatInstant, localDate, zoneLabel } from './personalTime'

export type DraftActivity = {
  title: string
  kind: 'fixed' | 'required' | 'task' | 'optional'
  duration_minutes: number | null
  priority: Priority | null
  starts_at: string | null
  ends_at: string | null
  available_from: string | null
  available_until: string | null
  preferred_from?: string | null
  deadline: string | null
  after: string | null
  before: string | null
}

export type DayDraft = {
  date: string
  date_choices?: string[]
  needs_date_choice?: boolean
  time_zone: string
  time_zone_explicit?: boolean
  date_assumed?: boolean
  available_from: string | null
  available_until: string | null
  activities: DraftActivity[]
  postponed?: { title: string; date: string }[]
  wants_break?: boolean
  break_minutes?: number | null
}

function blankActivity(): DraftActivity {
  return {
    title: '', kind: 'task', duration_minutes: null, priority: null,
    starts_at: null, ends_at: null, available_from: null, available_until: null,
    deadline: null, after: null, before: null,
  }
}

export function manualDraft(zone: string): DayDraft {
  return {
    date: localDate(Date.now(), zone), time_zone: zone, date_assumed: true,
    available_from: null, available_until: null, activities: [blankActivity()],
  }
}

function clockValue(value: string | null | undefined, zone: string) {
  if (!value) return null
  if (!value.includes('T')) return /^(?:[01]\d|2[0-3]):[0-5]\d/.test(value) ? value.slice(0, 5) : null
  const stamp = Date.parse(value)
  return Number.isFinite(stamp)
    ? new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(stamp)
    : null
}

function deadlineLabel(value: string, zone: string) {
  return value.includes('T') && Number.isFinite(Date.parse(value)) ? formatInstant(Date.parse(value), zone) : value
}

function activityRules(item: DraftActivity, zone: string) {
  const preferred = clockValue(item.preferred_from, zone)?.slice(0, 5)
  const from = clockValue(item.available_from, zone)?.slice(0, 5)
  const until = clockValue(item.available_until, zone)?.slice(0, 5)
  if (item.kind === 'fixed') {
    const start = clockValue(item.starts_at, zone)?.slice(0, 5) ?? '…'
    const end = clockValue(item.ends_at, zone)?.slice(0, 5) ?? '…'
    return `Agenda tetap ${start}–${end}`
  }
  return [
    preferred && (preferred === '18:00' ? 'Utamakan malam' : `Utamakan mulai ${preferred}`),
    from && until ? `Khusus ${from}–${until}` : from ? `Mulai paling awal ${from}` : until && `Selesai paling lambat ${until}`,
    item.deadline && `Tenggat ${deadlineLabel(item.deadline, zone)}`,
    item.after && `Setelah ${item.after}`,
    item.before && `Sebelum ${item.before}`,
  ].filter(Boolean).join(' · ')
}

const dayLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short', year: 'numeric' })
const maxMinutes = 2147483647

function DurationFields({ index, duration, onChange }: {
  index: number; duration: number | null; onChange: (value: number | null) => void
}) {
  function split(total: number | null) {
    return { total, hours: total && total >= 60 ? String(Math.floor(total / 60)) : '',
      minutes: total && total % 60 ? String(total % 60) : '' }
  }
  const [raw, setRaw] = useState(() => split(duration))
  const current = raw.total === duration ? raw : split(duration)
  if (current !== raw) setRaw(current)

  return (
    <div role="group" aria-label={`Durasi kegiatan ${index + 1}`} className="grid grid-cols-2 gap-2">
      {(['hours', 'minutes'] as const).map((field, part) => {
        const label = part === 0 ? 'Jam' : 'Menit'
        return <label key={field} className="block text-sm font-semibold">
          {label}
          <input className={inputClass} type="number" min={0} max={part === 0 ? Math.floor(maxMinutes / 60) : 59}
            step={1} placeholder="0" aria-label={`${label} kegiatan ${index + 1}`} value={current[field]}
            onChange={event => {
              const next = { ...current, [field]: event.currentTarget.value }
              if (event.currentTarget.validity.valid) {
                next.total = next.hours || next.minutes ? Number(next.hours) * 60 + Number(next.minutes) : null
                onChange(next.total)
              }
              setRaw(next)
            }} />
        </label>
      })}
    </div>
  )
}

export function AssistantDraftEditor({ draft, onChange, onSubmit, disabled, planning, error, heading }: {
  draft: DayDraft
  onChange: (next: DayDraft) => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
  disabled: boolean
  planning: boolean
  error?: string
  heading: RefObject<HTMLHeadingElement | null>
}) {
  const id = useId()
  const zone = draft.time_zone
  function chooseDate(date: string) {
    onChange({ ...draft, date, needs_date_choice: false, date_choices: [], date_assumed: false })
    requestAnimationFrame(() => heading.current?.focus())
  }

  function changeActivity(index: number, changes: Partial<DraftActivity> | null) {
    const oldTitle = draft.activities[index].title
    const newTitle = changes === null ? null : changes.title ?? oldTitle
    const activities = draft.activities.flatMap((item, position) => {
      if (position === index) return changes ? [{ ...item, ...changes }] : []
      if (!oldTitle.trim() || oldTitle === newTitle) return [item]
      return [{
        ...item,
        after: item.after?.toLowerCase() === oldTitle.toLowerCase() ? newTitle : item.after,
        before: item.before?.toLowerCase() === oldTitle.toLowerCase() ? newTitle : item.before,
      }]
    })
    const postponed = draft.postponed?.flatMap(item => item.title === oldTitle
      ? newTitle ? [{ ...item, title: newTitle }] : [] : [item])
    onChange({ ...draft, activities, postponed })
  }

  if (draft.needs_date_choice) {
    return (
      <section aria-labelledby={id} className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4">
        <h2 id={id} ref={heading} tabIndex={-1} className="font-semibold">Pilih hari untuk draf</h2>
        <p className="mt-1 text-sm text-slate-600">Rencana berlaku untuk satu hari. Kegiatan dari chat tetap terisi.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {draft.date_choices?.map(date => (
            <button key={date} type="button" className={secondaryButton} disabled={disabled}
              onClick={() => chooseDate(date)}>{dayLabel.format(dateStamp(date))}</button>
          ))}
        </div>
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={event => {
          event.preventDefault()
          const date = new FormData(event.currentTarget).get('manual_date')
          if (typeof date === 'string' && date) chooseDate(date)
        }}>
          <label className="block text-sm font-semibold">
            Pilih tanggal sendiri
            <input name="manual_date" className={inputClass} type="date" required disabled={disabled} />
          </label>
          <button className={primaryButton} type="submit" disabled={disabled}>Gunakan tanggal</button>
        </form>
      </section>
    )
  }

  return (
    <section className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4" aria-labelledby={id}>
      <h2 id={id} ref={heading} tabIndex={-1} className="font-semibold">Draf rencana</h2>
      <p className="mt-1 text-sm text-slate-600">Periksa tanggal, jam senggang, dan kegiatan. Zona draf {zoneLabel(zone)}.</p>
      <form className="mt-4" onSubmit={onSubmit} aria-busy={planning}>
        <fieldset disabled={disabled} className="min-w-0 space-y-4">
          <div className="grid gap-3 sm:grid-cols-3">
            <label className="block text-sm font-semibold">
              Tanggal rencana
              <input className={inputClass} type="date" value={draft.date} required
                onChange={event => onChange({ ...draft, date: event.target.value, date_assumed: false })} />
              {draft.date_assumed && <span className="mt-1 block text-xs font-normal text-slate-600">Hari ini dipakai sementara</span>}
            </label>
            <ClockField name="draft_from" label="Mulai senggang" value={draft.available_from} missing={!draft.available_from}
              onValueChange={available_from => onChange({ ...draft, available_from })} />
            <ClockField name="draft_until" label="Selesai senggang" value={draft.available_until} missing={!draft.available_until}
              onValueChange={available_until => onChange({ ...draft, available_until })} />
          </div>
          {draft.wants_break && (
            <label className="block max-w-56 text-sm font-semibold">
              Jeda antar kegiatan (menit)
              <input className={inputClass} type="number" min={0} max={1440} required value={draft.break_minutes ?? ''}
                onChange={event => onChange({ ...draft, break_minutes: event.target.value ? event.target.valueAsNumber : null })} />
            </label>
          )}
          <ol className="space-y-2" aria-label="Kegiatan dalam draf">
            {draft.activities.map((item, index) => (
              <li className="rounded-lg border border-slate-200 bg-white p-3" key={index}>
                <div className="grid items-start gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(8rem,11rem)]">
                  <label className="block text-sm font-semibold">
                    Nama kegiatan {index + 1}
                    <input className={inputClass} value={item.title} maxLength={200} required placeholder="Isi nama kegiatan"
                      onChange={event => changeActivity(index, { title: event.target.value })} />
                  </label>
                  {item.kind !== 'fixed' && (
                    <DurationFields index={index} duration={item.duration_minutes}
                      onChange={duration_minutes => changeActivity(index, { duration_minutes })} />
                  )}
                  {item.kind !== 'fixed' && (
                    <label className="block text-sm font-semibold">
                      Prioritas
                      <select className={inputClass} aria-label={`Prioritas kegiatan ${index + 1}`}
                        value={item.priority ?? 'medium'}
                        onChange={event => changeActivity(index, { priority: event.target.value as Priority })}>
                        {Object.entries(priorities).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
                      </select>
                    </label>
                  )}
                  <button type="button" className={`${secondaryButton} justify-self-start sm:justify-self-end sm:self-end`}
                    aria-label={`Hapus kegiatan ${index + 1}`} onClick={() => changeActivity(index, null)}>Hapus</button>
                </div>
                {draft.postponed?.filter(entry => entry.title === item.title).map(entry => (
                  <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600" key={entry.date}>
                    <span>Diusulkan pindah ke {entry.date}</span>
                    <button type="button" className="font-semibold underline" onClick={() => onChange({
                      ...draft, postponed: draft.postponed?.filter(other => other !== entry),
                    })}>Masukkan kembali</button>
                  </div>
                ))}
                <details className="mt-2 text-sm">
                  <summary className="cursor-pointer font-medium focus-visible:outline-2 focus-visible:outline-indigo-600">
                    Preferensi dan batas waktu
                  </summary>
                  <label className="mt-2 block max-w-56 text-sm font-semibold">
                    Jenis kegiatan
                    <select className={inputClass} value={item.kind}
                      onChange={event => changeActivity(index, { kind: event.target.value as DraftActivity['kind'] })}>
                      <option value="task">Tugas fleksibel</option>
                      <option value="required">Kebutuhan wajib</option>
                      <option value="optional">Opsional</option>
                      <option value="fixed">Agenda tetap</option>
                    </select>
                  </label>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {(item.kind === 'fixed'
                      ? ([['starts_at', 'Mulai agenda'], ['ends_at', 'Selesai agenda']] as const)
                      : ([['preferred_from', 'Utamakan mulai setelah'], ['available_from', 'Mulai paling awal'], ['available_until', 'Selesai paling lambat']] as const)
                    ).map(([field, label]) => (
                      <ClockField key={field} name={`activity_${index}_${field}`} label={label}
                        value={clockValue(item[field], zone)} clearable
                        onValueChange={value => changeActivity(index, { [field]: value })} />
                    ))}
                  </div>
                </details>
                {activityRules(item, zone) && <p className="mt-1 text-xs text-slate-600">{activityRules(item, zone)}</p>}
              </li>
            ))}
          </ol>
          <button type="button" className={secondaryButton} onClick={() => onChange({
            ...draft, activities: [...draft.activities, blankActivity()],
          })}>Tambah kegiatan</button>
          <div>
            {error && <p role="alert" className="mb-2 text-sm text-rose-700">{error}</p>}
            <button type="submit" className={primaryButton}>{planning ? 'Menyusun…' : 'Susun rencana'}</button>
          </div>
        </fieldset>
      </form>
    </section>
  )
}
