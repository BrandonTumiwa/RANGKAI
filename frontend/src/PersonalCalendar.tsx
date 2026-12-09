import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'

type Agenda = {
  id: string
  title: string
  kind: 'fixed_agenda' | 'personal_task'
  starts_at: string
  ends_at: string
}

const agendaUrl = '/api/fixed-agenda'
const calendarUrl = '/api/personal-calendar'
const hour = 60 * 60 * 1000
const day = 24 * hour
const wibOffset = 7 * hour
const timeZone = 'Asia/Jakarta'
const weekFormat = new Intl.DateTimeFormat('id-ID', { timeZone, dateStyle: 'medium' })
const weekdayFormat = new Intl.DateTimeFormat('id-ID', { timeZone, weekday: 'long' })
const dateFormat = new Intl.DateTimeFormat('id-ID', { timeZone, day: 'numeric', month: 'short' })
const timeFormat = new Intl.DateTimeFormat('id-ID', {
  timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
})

function wibDate(instant: number) {
  return new Date(instant + wibOffset).toISOString().slice(0, 10)
}

function wibMidnight(date: string) {
  return Date.parse(`${date}T00:00:00+07:00`)
}

function mondayOf(instant: number) {
  const weekday = new Date(instant + wibOffset).getUTCDay()
  return wibDate(instant - ((weekday + 6) % 7) * day)
}

function AgendaForm({
  token, onCancel, onSaved,
}: {
  token: string
  onCancel: () => void
  onSaved: (agenda: Agenda) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return

    const fields = new FormData(event.currentTarget)
    const title = String(fields.get('title')).trim()
    // The form's wall times are WIB even when the browser runs elsewhere.
    const startsAt = `${fields.get('starts_at')}:00+07:00`
    const endsAt = `${fields.get('ends_at')}:00+07:00`
    const start = Date.parse(startsAt)
    const end = Date.parse(endsAt)

    if (!title || Array.from(title).length > 200) {
      setError('Judul harus berisi 1–200 karakter.')
      return
    }
    if (Number.isNaN(start) || Number.isNaN(end)) {
      setError('Masukkan tanggal dan waktu yang valid.')
      return
    }
    if (end <= start) {
      setError('Waktu selesai harus setelah waktu mulai.')
      return
    }

    setError('')
    setSaving(true)
    try {
      const response = await fetch(agendaUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, starts_at: startsAt, ends_at: endsAt }),
      })
      if (response.status === 409) {
        setError('Waktunya bertumpang tindih dengan agenda yang sudah ada.')
        return
      }
      if (!response.ok) throw new Error('Agenda creation failed')
      const agenda: Omit<Agenda, 'kind'> = await response.json()
      onSaved({ ...agenda, kind: 'fixed_agenda' })
    } catch {
      setError('Agenda gagal disimpan. Silakan coba lagi.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section id="form-agenda" aria-labelledby="agenda-form-heading" className="mb-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 id="agenda-form-heading" className="text-base font-semibold">Tambah agenda tetap</h2>
      <form className="mt-4 space-y-4" onSubmit={save} aria-busy={saving}>
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <label className="block text-sm font-medium sm:col-span-2 xl:col-span-1">
            Judul
            <input name="title" required autoFocus className={inputClass} />
          </label>
          <label className="block min-w-0 text-sm font-medium">
            Mulai (WIB)
            <input name="starts_at" type="datetime-local" step={60} required className={inputClass} />
          </label>
          <label className="block min-w-0 text-sm font-medium">
            Selesai (WIB)
            <input name="ends_at" type="datetime-local" step={60} required className={inputClass} />
          </label>
        </div>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={saving} className={secondaryButton}>Batal</button>
          <button type="submit" disabled={saving} className={primaryButton}>
            {saving ? 'Menyimpan…' : 'Simpan agenda'}
          </button>
        </div>
      </form>
    </section>
  )
}

function CalendarDay({
  start, today, agendas,
}: {
  start: number
  today: boolean
  agendas: Agenda[]
}) {
  const end = start + day
  const entries = agendas.filter(agenda => Date.parse(agenda.starts_at) < end && Date.parse(agenda.ends_at) > start)

  return (
    <li aria-current={today ? 'date' : undefined} className="min-w-0 bg-white md:min-h-56">
      <div className={`flex items-baseline justify-between gap-2 border-b border-slate-100 px-4 py-2.5 md:block ${today ? 'bg-indigo-50' : 'bg-slate-50'}`}>
        <h3 className={`text-sm font-semibold ${today ? 'text-indigo-800' : 'text-slate-800'}`}>{weekdayFormat.format(start)}</h3>
        <p className="text-xs text-slate-600 md:mt-0.5">{dateFormat.format(start)}</p>
      </div>
      {entries.length > 0 && (
        <ul className="space-y-2 px-1 pt-2 pb-3">
          {entries.map(agenda => {
            const from = Math.max(start, Date.parse(agenda.starts_at))
            const to = Math.min(end, Date.parse(agenda.ends_at))
            return (
              <li key={agenda.id} className="min-w-0 rounded-lg bg-indigo-50/65 px-3 py-2.5 ring-1 ring-slate-200/90 ring-inset">
                <p className="text-sm leading-snug font-bold wrap-anywhere text-slate-950">{agenda.title}</p>
                {agenda.kind === 'personal_task' && <p className="mt-0.5 text-xs text-indigo-800">Tugas Personal</p>}
                <p className="mt-1 text-xs leading-4 font-medium tracking-tight text-slate-700 tabular-nums">
                  {timeFormat.format(from)}–{to === end ? '24.00' : timeFormat.format(to)}
                </p>
              </li>
            )
          })}
        </ul>
      )}
    </li>
  )
}

export function PersonalCalendar({ token, initialDate }: { token: string; initialDate: string | null }) {
  const [week, setWeek] = useState(() => {
    const selected = initialDate ? wibMidnight(initialDate) : NaN
    return mondayOf(Number.isFinite(selected) && wibDate(selected) === initialDate ? selected : Date.now())
  })
  const [loaded, setLoaded] = useState<{ week: string; agendas: Agenda[] }>()
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [formOpen, setFormOpen] = useState(false)
  const addButton = useRef<HTMLButtonElement>(null)
  const loadRequest = useRef<AbortController>(null)

  const weekStart = wibMidnight(week)
  const today = wibDate(Date.now())
  const agendas = loaded?.week === week ? loaded.agendas : undefined

  useEffect(() => {
    const controller = new AbortController()
    loadRequest.current = controller

    async function loadWeek() {
      try {
        const response = await fetch(`${calendarUrl}?week_start=${week}`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Calendar request failed')
        const agendas: Agenda[] = await response.json()
        if (!controller.signal.aborted) {
          setLoaded({ week, agendas })
          setLoadError(false)
        }
      } catch {
        if (!controller.signal.aborted) setLoadError(true)
      }
    }

    void loadWeek()
    return () => controller.abort()
  }, [token, week, reload])

  function goToWeek(next: string) {
    if (next === week) return
    loadRequest.current?.abort()
    setLoadError(false)
    setWeek(next)
  }

  function closeForm() {
    setFormOpen(false)
    addButton.current?.focus()
  }

  function showSaved(agenda: Agenda) {
    const savedWeek = mondayOf(Date.parse(agenda.starts_at))
    loadRequest.current?.abort()
    setLoaded(previous => ({
      week: savedWeek,
      agendas: [...(previous?.week === savedWeek ? previous.agendas : []), agenda].sort(
        (first, second) => Date.parse(first.starts_at) - Date.parse(second.starts_at),
      ),
    }))
    setLoadError(false)
    setWeek(savedWeek)
    setReload(current => current + 1)
    closeForm()
  }

  return (
    <div className="[font-family:Inter,'Segoe_UI_Variable_Text','Segoe_UI',system-ui,sans-serif]">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">Kalender Personal</h1>
        <button
          ref={addButton}
          type="button"
          aria-expanded={formOpen}
          aria-controls={formOpen ? 'form-agenda' : undefined}
          onClick={() => setFormOpen(true)}
          className={primaryButton}
        >
          <span aria-hidden="true" className="text-lg leading-none">+</span>
          Tambah agenda
        </button>
      </div>

      {formOpen && <AgendaForm token={token} onCancel={closeForm} onSaved={showSaved} />}

      <section aria-labelledby="week-heading" className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
          <div>
            <h2 id="week-heading" className="text-base font-semibold">
              {weekFormat.formatRange(weekStart, weekStart + 6 * day)}
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">Agenda dan tugas · WIB</p>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="Navigasi pekan" role="group">
            <button type="button" aria-label="Pekan sebelumnya" onClick={() => goToWeek(wibDate(weekStart - 7 * day))} className={secondaryButton}>‹</button>
            <button type="button" onClick={() => goToWeek(mondayOf(Date.now()))} className={secondaryButton}>Pekan ini</button>
            <button type="button" aria-label="Pekan berikutnya" onClick={() => goToWeek(wibDate(weekStart + 7 * day))} className={secondaryButton}>›</button>
          </div>
        </div>

        {loadError && (
          <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-4 py-3">
            <p role="alert" className="text-sm text-rose-700">Gagal memuat agenda.</p>
            <button
              type="button"
              className={secondaryButton}
              onClick={() => {
                setLoadError(false)
                setReload(current => current + 1)
              }}
            >
              Coba lagi
            </button>
          </div>
        )}
        {!agendas && !loadError && <p role="status" className="px-4 py-3 text-sm text-slate-600">Memuat agenda…</p>}
        {agendas?.length === 0 && !loadError && <p className="px-4 py-3 text-sm text-slate-600">Belum ada agenda pekan ini.</p>}

        <ol className="grid gap-px border-t border-slate-200 bg-slate-200 md:grid-cols-7">
          {Array.from({ length: 7 }, (_, index) => {
            const start = weekStart + index * day
            const date = wibDate(start)
            return <CalendarDay key={date} start={start} today={date === today} agendas={agendas ?? []} />
          })}
        </ol>
      </section>
    </div>
  )
}
