import { useEffect, useState } from 'react'
import { isTaskOverdue, OverdueTaskBadge } from './PersonalTasks'
import type { Task } from './PersonalTasks'
import type { Agenda } from './PersonalCalendar'
import { calendarQuery } from './PersonalCalendar'
import { addDays, calendarDayTime, calendarEntryState, calendarLink, dateStamp, entriesForLocalDay, formatDuration, formatInstant, localDate, mondayOf, zoneLabel } from './personalTime'
import { SessionTime } from './ScheduleResult'
import { primaryButton, priorities, secondaryButton } from './personalStyles'

type Resource<T> = { data?: T; failed?: boolean }

function useResource<T>(url: string | null, token: string) {
  const [resource, setResource] = useState<Resource<T> & { url: string; token: string }>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!url) return
    const request = new AbortController()
    fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: request.signal, cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('Request failed')
        const data = await response.json() as T
        if (!request.signal.aborted) setResource({ url, token, data })
      })
      .catch(() => { if (!request.signal.aborted) setResource({ url, token, failed: true }) })
    return () => request.abort()
  }, [url, token, attempt])

  const current = resource?.url === url && resource.token === token ? resource : undefined
  return { ...current, retry: () => { setResource(undefined); setAttempt(attempt => attempt + 1) } }
}

const fullDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'full' })
const deadlineOf = (task: Task) => task.due_at ? Date.parse(task.due_at) : Infinity
const entryKind = (entry: Agenda) => entry.kind === 'team_task' ? 'Tugas Tim' : entry.kind === 'personal_task' ? 'Tugas terjadwal' : 'Agenda tetap'

export function Today({ token, zone }: { token: string; zone: string }) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const updateClock = () => setNow(Date.now())
    const timer = window.setInterval(updateClock, 30_000)
    window.addEventListener('focus', updateClock)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', updateClock) }
  }, [])
  const tasks = useResource<Task[]>('/api/personal-tasks', token)
  const date = localDate(now, zone)
  const week = useResource<Agenda[]>(calendarQuery(mondayOf(date), zone), token)
  const schedule = entriesForLocalDay(week.data ?? [], date, zone)
  const showUpcoming = Boolean(week.data && schedule.every(entry => calendarEntryState(entry, now) === 'Sudah lewat'))
  const upcoming = useResource<Agenda | null>(showUpcoming
    ? '/api/personal-calendar/next?' + new URLSearchParams({ from_date: addDays(date, 1), time_zone: zone })
    : null, token)
  const needsAttention = (tasks.data ?? [])
    .filter(task => !task.completed)
    .sort((a, b) => Number(isTaskOverdue(b, now)) - Number(isTaskOverdue(a, now))
      || priorities[b.priority].rank - priorities[a.priority].rank
      || deadlineOf(a) - deadlineOf(b) || a.title.localeCompare(b.title, 'id'))
    .filter((task, index) => index < 4 || isTaskOverdue(task, now))

  return (
    <div className="min-w-0 space-y-5">
      <header className="rounded-2xl border border-indigo-100 bg-indigo-50/70 p-5 sm:p-7">
        <p className="text-sm font-semibold text-indigo-800">{fullDate.format(dateStamp(date))}</p>
        <h1 className="mt-1 text-3xl font-bold tracking-tight text-slate-950 sm:text-4xl">Hari Ini</h1>
        <div className="mt-5 flex flex-wrap gap-2.5">
          <a href="#tugas-personal?baru=1" className={primaryButton}>Tambah tugas</a>
          <a href="#kalender" className={secondaryButton}>Kalender mingguan</a>
        </div>
      </header>

      <section aria-labelledby="today-agenda" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <h2 id="today-agenda" className="text-lg font-semibold tracking-tight">Jadwal hari ini</h2>
        {week.failed ? (
          <div className="mt-3 flex flex-wrap items-center gap-2.5">
            <p role="alert" className="text-sm text-rose-800">Gagal memuat jadwal.</p>
            <button onClick={week.retry} className={secondaryButton}>Coba lagi</button>
          </div>
        ) : !week.data ? (
          <p role="status" className="mt-3 text-sm text-slate-600">Memuat jadwal…</p>
        ) : schedule.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">Belum ada jadwal hari ini.</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {schedule.map(entry => {
              const state = calendarEntryState(entry, now)
              return <li key={entry.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                <div className="min-w-0">
                  <h3 className="font-semibold wrap-anywhere">{entry.title}</h3>
                  <p className="mt-1 text-sm text-slate-700 tabular-nums">{calendarDayTime(entry, date, zone)} {zoneLabel(zone)}</p>
                  <p className="text-xs text-slate-600">{entryKind(entry)}</p>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${state === 'Sedang berlangsung' ? 'bg-indigo-100 text-indigo-900' : 'bg-slate-100 text-slate-700'}`}>{state}</span>
              </li>
            })}
          </ul>
        )}
        {showUpcoming && <section aria-labelledby="upcoming-agenda" className="mt-4 border-t border-slate-200 pt-3">
          <h3 id="upcoming-agenda" className="font-semibold">Agenda mendatang</h3>
          {upcoming.failed ? <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="alert" className="text-sm text-rose-800">Gagal memuat agenda mendatang.</p>
            <button onClick={upcoming.retry} className={secondaryButton}>Coba lagi</button>
          </div> : upcoming.data === undefined ? <p role="status" className="mt-2 text-sm text-slate-600">Memuat agenda mendatang…</p>
            : upcoming.data ? <article className="mt-2 rounded-lg bg-slate-50 p-3">
              <h4 className="font-semibold wrap-anywhere">{upcoming.data.title}</h4>
              <p className="mt-1 text-sm text-slate-700"><time dateTime={upcoming.data.starts_at}>{fullDate.format(dateStamp(localDate(Date.parse(upcoming.data.starts_at), zone)))}</time></p>
              <p className="text-sm text-slate-700"><SessionTime slot={upcoming.data} zone={zone} /></p>
              <a href={calendarLink(upcoming.data.starts_at, zone)} className="mt-2 inline-block text-sm font-semibold text-indigo-800 underline">Lihat di Kalender</a>
            </article> : <p className="mt-2 text-sm text-slate-600">Belum ada agenda mendatang.</p>}
        </section>}
      </section>

      <section aria-labelledby="attention-tasks" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <h2 id="attention-tasks" className="text-lg font-semibold tracking-tight">Tugas perlu perhatian</h2>
          <a href="#tugas-personal" className="text-sm font-semibold text-indigo-800 underline underline-offset-4">Lihat semua tugas</a>
        </div>
        {tasks.failed ? (
          <div className="mt-3 flex flex-wrap items-center gap-2.5">
            <p role="alert" className="text-sm text-rose-800">Gagal memuat tugas.</p>
            <button onClick={tasks.retry} className={secondaryButton}>Coba lagi</button>
          </div>
        ) : !tasks.data ? (
          <p role="status" className="mt-3 text-sm text-slate-600">Memuat tugas…</p>
        ) : needsAttention.length === 0 ? (
          <p className="mt-3 text-sm text-slate-600">{tasks.data.length ? 'Tidak ada tugas aktif.' : 'Belum ada tugas. Tambah tugas untuk mulai menyusun jadwal.'}</p>
        ) : (
          <ul className="mt-2 divide-y divide-slate-100">
            {needsAttention.map(task => {
              const overdue = isTaskOverdue(task, now)
              const saved = task.scheduled_sessions ?? 0
              const remaining = task.session_count - saved
              const toCalendar = !overdue && remaining === 0 && task.first_scheduled_at
              const findTime = !overdue && remaining > 0
              const target = toCalendar ? calendarLink(toCalendar, zone)
                : '#tugas-personal?' + new URLSearchParams({ task: task.id, ...(findTime ? { aksi: 'cari' } : {}) })
              const action = toCalendar ? 'Lihat di Kalender' : findTime
                ? saved > 0 ? `Cari waktu untuk ${remaining} sesi tersisa` : 'Cari waktu'
                : 'Lihat detail tugas'
              return (
              <li key={task.id} className="flex flex-wrap items-start justify-between gap-2 py-3">
                <div className="min-w-0 flex-1 basis-44">
                  <p className="font-semibold wrap-anywhere">{task.title}</p>
                  <p className="mt-1 text-sm text-slate-600">
                    {task.session_count > 1 ? `${task.session_count} sesi × ` : ''}{formatDuration(task.duration_minutes)}
                    {task.due_at ? <>{' · '}<time dateTime={task.due_at}>{formatInstant(Date.parse(task.due_at), zone)} {zoneLabel(zone)}</time></> : ' · Tanpa tenggat'}
                  </p>
                  {overdue && <div className="mt-1"><OverdueTaskBadge /></div>}
                  <a href={target} aria-label={`${action} · ${task.title}`} className="mt-2 inline-block text-sm font-semibold text-indigo-800 underline underline-offset-4">{action}</a>
                </div>
                <span className={`rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${priorities[task.priority].badge}`}>
                  Prioritas {priorities[task.priority].label.toLowerCase()}
                </span>
              </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
