import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { addDays, calendarDayTime, dateStamp, entriesForLocalDay, formatClock, formatInstant, localDate, mondayOf, wallInstant, zoneLabel } from './personalTime'
import { inputClass, primaryButton, priorities, secondaryButton } from './personalStyles'
import type { Priority } from './personalStyles'

export type Agenda = {
  id: string
  title: string
  kind: 'fixed_agenda' | 'personal_task' | 'team_task'
  starts_at: string
  ends_at: string
  priority?: Priority | null
}

const agendaUrl = '/api/fixed-agenda'
const DateTimeField = lazy(() => import('./DateTimeField'))
export const calendarQuery = (week: string, zone: string) =>
  '/api/personal-calendar?' + new URLSearchParams({ week_start: week, time_zone: zone })
const weekFormat = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'medium' })
const weekdayFormat = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long' })
const dateFormat = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', day: 'numeric', month: 'short' })

function agendaFieldValue(value: string, zone: string) {
  const instant = Date.parse(value)
  return `${localDate(instant, zone)}T${formatClock(instant, zone)}`
}

async function agendaError(response: Response, fallback: string) {
  const body = await response.json().catch(() => null)
  return typeof body?.detail === 'string' && response.status < 500 ? body.detail : fallback
}

function AgendaForm({
  token, zone, agenda, onCancel, onSaved,
}: {
  token: string
  zone: string
  agenda?: Agenda
  onCancel: () => void
  onSaved: (agenda: Agenda) => void
}) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = useRef(false)
  const initialStart = agenda ? agendaFieldValue(agenda.starts_at, zone) : ''
  const initialEnd = agenda ? agendaFieldValue(agenda.ends_at, zone) : ''

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return

    const fields = new FormData(event.currentTarget)
    const title = String(fields.get('title')).trim()
    const startValue = String(fields.get('starts_at') ?? '')
    const endValue = String(fields.get('ends_at') ?? '')
    const startsAt = agenda && startValue === initialStart ? agenda.starts_at : wallInstant(startValue, zone)
    const endsAt = agenda && endValue === initialEnd ? agenda.ends_at : wallInstant(endValue, zone)

    if (!title || Array.from(title).length > 200) {
      setError('Judul harus berisi 1–200 karakter.')
      return
    }
    if (!startValue || !endValue) {
      setError('Isi tanggal dan jam Mulai serta Selesai.')
      return
    }
    if (!startsAt || !endsAt) {
      setError('Pilih tanggal dan jam yang valid dan tidak ambigu di zona aktif.')
      return
    }
    if (Date.parse(endsAt) <= Date.parse(startsAt)) {
      setError('Waktu selesai harus setelah waktu mulai.')
      return
    }

    setError('')
    pending.current = true
    setSaving(true)
    const fallback = 'Agenda gagal disimpan. Silakan coba lagi.'
    try {
      const response = await fetch(agenda ? `${agendaUrl}/${agenda.id}` : agendaUrl, {
        method: agenda ? 'PATCH' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, starts_at: startsAt, ends_at: endsAt }),
      })
      if (!response.ok) {
        const message = await agendaError(response, fallback)
        setError(agenda && response.status === 409 ? `${message} Jadwal lama tetap tersimpan.` : message)
        return
      }
      const savedAgenda: Omit<Agenda, 'kind'> = await response.json()
      onSaved({ ...savedAgenda, kind: 'fixed_agenda' })
    } catch {
      setError(fallback)
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <section id="form-agenda" aria-labelledby="agenda-form-heading" className="mb-5 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 id="agenda-form-heading" className="text-base font-semibold">{agenda ? 'Edit agenda' : 'Tambah agenda tetap'}</h2>
      {!agenda && <p className="mt-1 text-sm text-slate-700">Contohnya, kuliah 09:00–11:00. Jam itu langsung terisi saat agenda disimpan. Untuk pekerjaan yang masih perlu dicari jamnya, buat Tugas Personal.</p>}
      <Suspense fallback={<p role="status" className="mt-4 text-sm text-slate-600">Memuat pemilih tanggal dan jam…</p>}>
      <form className="mt-4 space-y-4" onSubmit={save} aria-busy={saving}>
        <fieldset disabled={saving} className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <legend className="sr-only">Rincian agenda</legend>
          <label className="block text-sm font-medium sm:col-span-2 xl:col-span-1">
            Judul
            <input name="title" required maxLength={200} autoFocus defaultValue={agenda?.title} className={inputClass} />
          </label>
            <DateTimeField name="starts_at" label={`Mulai (${zoneLabel(zone)})`} zone={zone} initialValue={initialStart} />
            <DateTimeField name="ends_at" label={`Selesai (${zoneLabel(zone)})`} zone={zone} initialValue={initialEnd} />
        </fieldset>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" onClick={onCancel} disabled={saving} className={secondaryButton}>Batal</button>
          <button type="submit" disabled={saving} className={primaryButton}>
            {saving ? 'Menyimpan…' : 'Simpan agenda'}
          </button>
        </div>
      </form>
      </Suspense>
    </section>
  )
}

function DeleteAgendaDialog({ agenda, token, zone, onClose, onDeleted }: {
  agenda: Agenda; token: string; zone: string; onClose: () => void; onDeleted: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])

  function cancel() {
    if (pending.current) return
    dialog.current?.close()
    onClose()
  }

  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setDeleting(true)
    setError('')
    const fallback = 'Agenda gagal dihapus. Silakan coba lagi.'
    try {
      const response = await fetch(`${agendaUrl}/${agenda.id}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` },
      })
      if (response.ok) {
        dialog.current?.close()
        onDeleted()
      } else {
        setError(await agendaError(response, fallback))
      }
    } catch {
      setError(fallback)
    } finally {
      pending.current = false
      setDeleting(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="delete-agenda-title" aria-describedby="delete-agenda-summary"
      onCancel={event => { event.preventDefault(); cancel() }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/40">
      <h2 id="delete-agenda-title" className="text-lg font-semibold">Hapus agenda?</h2>
      <p id="delete-agenda-summary" className="mt-2 text-sm text-slate-700">
        <strong className="wrap-anywhere">{agenda.title}</strong><br />
        {formatInstant(Date.parse(agenda.starts_at), zone)} – {formatInstant(Date.parse(agenda.ends_at), zone)} {zoneLabel(zone)}.
        Jam ini akan bebas untuk penjadwalan kembali.
      </p>
      <form className="mt-4 space-y-3" onSubmit={remove} aria-busy={deleting}>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus disabled={deleting} onClick={cancel} className={secondaryButton}>Batal</button>
          <button type="submit" disabled={deleting} className={`${primaryButton} bg-rose-700 hover:bg-rose-800`}>
            {deleting ? 'Menghapus…' : 'Hapus agenda'}
          </button>
        </div>
      </form>
    </dialog>
  )
}

function CalendarDay({ date, zone, today, agendas }: { date: string; zone: string; today: boolean; agendas: Agenda[] }) {
  const start = dateStamp(date)
  const entries = entriesForLocalDay(agendas, date, zone)
  const hasEntries = entries.length > 0

  return (
    <li aria-current={today ? 'date' : undefined} className="min-w-0 bg-white md:min-h-56">
      <div className={`flex items-baseline justify-between gap-2 border-b border-slate-100 px-4 ${hasEntries || today ? 'py-2.5' : 'py-2'} md:block md:py-2.5 ${today ? 'bg-indigo-50' : 'bg-slate-50'}`}>
        <div className="flex items-baseline gap-2 md:block">
          <h3 className={`text-sm font-semibold ${today ? 'text-indigo-800' : 'text-slate-800'}`}>{weekdayFormat.format(start)}</h3>
          <p className="text-xs text-slate-600 md:mt-0.5">{dateFormat.format(start)}</p>
        </div>
        {!hasEntries && (
          <span className="text-xs text-slate-500 md:hidden">{today ? 'Kosong hari ini' : 'Kosong'}</span>
        )}
      </div>
      {hasEntries && (
        <ul className="space-y-2 px-1.5 pt-2 pb-3">
          {entries.map(agenda => {
            const isTeam = agenda.kind === 'team_task'
            const isPersonal = agenda.kind === 'personal_task'
            const cardStyle = isTeam
              ? 'border-violet-200 bg-violet-50/50'
              : isPersonal
              ? 'border-indigo-200 bg-indigo-50/70'
              : 'border-slate-200 bg-slate-50'
            const stripeStyle = isTeam
              ? 'bg-violet-600'
              : isPersonal
              ? 'bg-indigo-600'
              : 'bg-slate-300'
            const kindLabel = isTeam ? 'Sesi Tim' : isPersonal ? 'Sesi tugas Personal' : 'Agenda tetap'
            return (
              <li key={agenda.id} className={`relative min-w-0 overflow-hidden rounded-lg border py-2.5 pr-2.5 pl-3.5 ${cardStyle}`}>
                <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${stripeStyle}`} />
                <p className="text-xs font-semibold text-slate-600">{kindLabel}</p>
                <p className="mt-0.5 text-sm leading-snug font-bold wrap-anywhere text-slate-950">{agenda.title}</p>
                <p className="mt-1 text-xs leading-4 font-medium tracking-tight text-slate-700 tabular-nums">
                  {calendarDayTime(agenda, date, zone)}
                </p>
                {isPersonal && agenda.priority && (
                  <p className={`mt-2 inline-block rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${priorities[agenda.priority].badge}`}>
                    <span className="sr-only">Prioritas </span>{priorities[agenda.priority].label}
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </li>
  )
}

export function PersonalCalendar({ token, zone, initialDate }: { token: string; zone: string; initialDate: string | null }) {
  const [week, setWeek] = useState(() => {
    const valid = initialDate && /^\d{4}-\d{2}-\d{2}$/.test(initialDate) && Number.isFinite(dateStamp(initialDate))
    return mondayOf(valid ? initialDate : localDate(Date.now(), zone))
  })
  const [loaded, setLoaded] = useState<{ week: string; agendas: Agenda[] }>()
  const [loadError, setLoadError] = useState(false)
  const [reload, setReload] = useState(0)
  const [creating, setCreating] = useState(false)
  const [managing, setManaging] = useState(false)
  const [editing, setEditing] = useState<Agenda>()
  const [deleting, setDeleting] = useState<Agenda>()
  const [notice, setNotice] = useState('')
  const addButton = useRef<HTMLButtonElement>(null)
  const manageButton = useRef<HTMLButtonElement>(null)
  const manageHeading = useRef<HTMLHeadingElement>(null)
  const loadRequest = useRef<AbortController>(null)

  const today = localDate(Date.now(), zone)
  const agendas = loaded?.week === week ? loaded.agendas : undefined
  const weekEnd = addDays(week, 6)
  const weekLabel = weekFormat.formatRange(dateStamp(week), dateStamp(weekEnd))
  const fixedAgendas = agendas?.filter(agenda => agenda.kind === 'fixed_agenda').sort(
    (a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.id.localeCompare(b.id),
  )

  useEffect(() => {
    if (managing) manageHeading.current?.focus()
  }, [managing])

  useEffect(() => {
    const controller = new AbortController()
    loadRequest.current = controller

    async function loadWeek() {
      try {
        const response = await fetch(calendarQuery(week, zone), {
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
  }, [token, week, zone, reload])

  function goToWeek(next: string) {
    if (next === week) return
    loadRequest.current?.abort()
    setLoadError(false)
    setWeek(next)
  }

  function closeCreate() {
    setCreating(false)
    addButton.current?.focus()
  }

  function closeManagement() {
    setManaging(false)
    manageButton.current?.focus()
  }

  function closeEdit() {
    setEditing(undefined)
    manageHeading.current?.focus()
  }

  function showSaved(agenda: Agenda) {
    const startDate = localDate(Date.parse(agenda.starts_at), zone)
    const endDate = localDate(Date.parse(agenda.ends_at) - 1, zone)
    const savedWeek = editing ? week : mondayOf(startDate)
    const visible = !editing || (startDate <= weekEnd && endDate >= week)
    loadRequest.current?.abort()
    setLoaded(previous => ({
      week: savedWeek,
      agendas: [
        ...(previous?.week === savedWeek ? previous.agendas.filter(entry => entry.id !== agenda.id) : []),
        ...(visible ? [agenda] : []),
      ],
    }))
    setLoadError(false)
    setWeek(savedWeek)
    setReload(current => current + 1)
    setNotice(editing ? 'Perubahan agenda disimpan.' : 'Agenda disimpan.')
    if (editing) closeEdit()
    else closeCreate()
  }

  function showDeleted(agenda: Agenda) {
    loadRequest.current?.abort()
    setLoaded(previous => previous && ({
      week: previous.week, agendas: previous.agendas.filter(entry => entry.id !== agenda.id),
    }))
    setDeleting(undefined)
    setNotice('Agenda dihapus.')
    setReload(current => current + 1)
    manageHeading.current?.focus()
  }

  return (
    <div className="min-w-0">
      <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
        <h1 className="text-3xl font-semibold tracking-tight">Kalender Personal</h1>
        <div className="flex flex-wrap gap-2">
        <button type="button" ref={manageButton} aria-expanded={managing} aria-controls={managing ? 'manage-agenda' : undefined}
          disabled={creating || Boolean(editing)} onClick={() => {
            if (managing) closeManagement()
            else { setNotice(''); setManaging(true) }
          }} className={secondaryButton}>
          Kelola agenda
        </button>
        <button
          ref={addButton}
          type="button"
          aria-expanded={creating}
          aria-controls={creating ? 'form-agenda' : undefined}
          disabled={managing}
          onClick={() => { setCreating(true); setNotice('') }}
          className={primaryButton}
        >
          <span aria-hidden="true" className="text-lg leading-none">+</span>
          Tambah agenda
        </button>
        </div>
      </div>

      {notice && <p role="status" className="mb-4 text-sm font-semibold text-emerald-800">{notice}</p>}
      {creating && <AgendaForm token={token} zone={zone} onCancel={closeCreate} onSaved={showSaved} />}
      {managing && (
        <section id="manage-agenda" aria-labelledby="manage-agenda-heading" className="mb-5 space-y-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 id="manage-agenda-heading" ref={manageHeading} tabIndex={-1} className="text-lg font-semibold">Kelola agenda</h2>
              <p className="text-sm text-slate-600">{weekLabel} · {zoneLabel(zone)}</p>
            </div>
            {!editing && <button type="button" onClick={closeManagement} className={secondaryButton}>Tutup panel</button>}
          </div>
          {editing ? <AgendaForm key={editing.id} token={token} zone={zone} agenda={editing} onCancel={closeEdit} onSaved={showSaved} />
            : loadError ? <p role="status" className="text-sm text-slate-700">Gagal memuat daftar. Pilih Coba lagi di Kalender.</p>
            : !fixedAgendas ? <p role="status" className="text-sm text-slate-700">Memuat agenda tetap…</p>
            : fixedAgendas.length === 0 ? <p className="text-sm text-slate-700">Belum ada agenda tetap pekan ini.</p>
            : <ul className="divide-y divide-slate-200">
              {fixedAgendas.map(agenda => (
                <li key={agenda.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0 flex-1 basis-56">
                    <p className="font-semibold wrap-anywhere">{agenda.title}</p>
                    <p className="text-sm text-slate-600 tabular-nums">
                      {formatInstant(Date.parse(agenda.starts_at), zone)} – {
                        localDate(Date.parse(agenda.starts_at), zone) === localDate(Date.parse(agenda.ends_at), zone)
                          ? formatClock(Date.parse(agenda.ends_at), zone) : formatInstant(Date.parse(agenda.ends_at), zone)}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" aria-label={`Edit agenda ${agenda.title}`} className={secondaryButton}
                      onClick={() => { setNotice(''); setEditing(agenda) }}>Edit agenda</button>
                    <button type="button" aria-label={`Hapus agenda ${agenda.title}`} className={`${secondaryButton} text-rose-700`}
                      onClick={() => { setNotice(''); setDeleting(agenda) }}>Hapus agenda</button>
                  </div>
                </li>
              ))}
            </ul>}
        </section>
      )}
      {deleting && <DeleteAgendaDialog agenda={deleting} token={token} zone={zone} onClose={() => setDeleting(undefined)}
        onDeleted={() => showDeleted(deleting)} />}

      <section aria-labelledby="week-heading" className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-4 py-4 sm:px-5">
          <div>
            <h2 id="week-heading" className="text-base font-semibold">
              {weekLabel}
            </h2>
            <p className="mt-0.5 text-xs text-slate-600">Agenda dan tugas · {zoneLabel(zone)}</p>
            <p className="mt-1 text-xs text-slate-700">
              <strong className="font-semibold">Agenda tetap</strong> punya jam yang sudah ditentukan dan memblokir waktu itu saat mencari slot.
            </p>
          </div>
          <div className="flex flex-wrap gap-2" aria-label="Navigasi pekan" role="group">
            <button type="button" aria-label="Pekan sebelumnya" onClick={() => goToWeek(addDays(week, -7))} className={secondaryButton}>‹</button>
            <button type="button" onClick={() => goToWeek(mondayOf(today))} className={secondaryButton}>Pekan ini</button>
            <button type="button" aria-label="Pekan berikutnya" onClick={() => goToWeek(addDays(week, 7))} className={secondaryButton}>›</button>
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
            const date = addDays(week, index)
            return <CalendarDay key={date} date={date} zone={zone} today={date === today} agendas={agendas ?? []} />
          })}
        </ol>
      </section>
    </div>
  )
}
