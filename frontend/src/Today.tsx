import { useEffect, useState } from 'react'
import { isTaskOverdue, OverdueTaskBadge } from './PersonalTasks'
import type { Task } from './PersonalTasks'
import type { Agenda } from './PersonalCalendar'
import { calendarQuery } from './PersonalCalendar'
import {
  addDays, calendarDayTime, calendarEntryState, calendarLink, dateStamp,
  entriesForLocalDay, formatDuration, formatInstant, localDate, mondayOf, wallInstant, zoneLabel,
} from './personalTime'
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

function EntryKindIcon({ kind }: { kind: Agenda['kind'] }) {
  if (kind === 'team_task') {
    return (
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-3.5 shrink-0">
        <path d="M7.5 9.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5Zm6-1a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM3 15.5c0-2 2-3.5 4.5-3.5s4.5 1.5 4.5 3.5M12.5 12c1.9 0 3.5 1.2 3.5 3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    )
  }
  if (kind === 'personal_task') {
    return (
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-3.5 shrink-0">
        <path d="M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14Z" stroke="currentColor" strokeWidth="1.6" />
        <path d="m7.2 10.2 1.9 1.9 3.7-3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )
  }
  return (
    <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-3.5 shrink-0">
      <rect x="3.5" y="4.5" width="13" height="12" rx="2" stroke="currentColor" strokeWidth="1.6" />
      <path d="M7 3v3m6-3v3M3.5 8.5h13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}

function entryCardClass(kind: Agenda['kind'], state: ReturnType<typeof calendarEntryState>) {
  const muted = state === 'Sudah lewat' ? 'opacity-80' : ''
  if (kind === 'personal_task') {
    return `border-indigo-200 border-l-4 border-l-indigo-600 bg-indigo-50/60 ${muted}`
  }
  if (kind === 'team_task') {
    return `border-indigo-200 border-l-4 border-l-slate-700 bg-indigo-50/30 ${muted}`
  }
  return `border-slate-200 bg-slate-50/80 ${muted}`
}

function stateBadgeClass(state: ReturnType<typeof calendarEntryState>) {
  if (state === 'Sedang berlangsung') return 'bg-indigo-100 text-indigo-900 ring-indigo-200'
  if (state === 'Berikutnya') return 'bg-emerald-50 text-emerald-900 ring-emerald-200'
  return 'bg-slate-100 text-slate-700 ring-slate-200'
}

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

  const activeTasks = (tasks.data ?? []).filter(task => !task.completed)
  const overdueCount = activeTasks.filter(task => isTaskOverdue(task, now)).length
  const unscheduledCount = activeTasks.filter(task => (task.scheduled_sessions ?? 0) < task.session_count).length
  const needsAttention = [...activeTasks]
    .sort((a, b) => Number(isTaskOverdue(b, now)) - Number(isTaskOverdue(a, now))
      || priorities[b.priority].rank - priorities[a.priority].rank
      || deadlineOf(a) - deadlineOf(b) || a.title.localeCompare(b.title, 'id'))
    .filter((task, index) => index < 4 || isTaskOverdue(task, now))

  const dayStart = wallInstant(`${date}T00:00`, zone)
  const dayEnd = wallInstant(`${addDays(date, 1)}T00:00`, zone)
  const dayStartMs = dayStart ? Date.parse(dayStart) : null
  const dayEndMs = dayEnd ? Date.parse(dayEnd) : null
  const scheduledMinutes = schedule.reduce((total, entry) => {
    const start = Date.parse(entry.starts_at)
    const end = Date.parse(entry.ends_at)
    const from = dayStartMs !== null ? Math.max(start, dayStartMs) : start
    const to = dayEndMs !== null ? Math.min(end, dayEndMs) : end
    return total + Math.max(0, Math.round((to - from) / 60_000))
  }, 0)
  const ongoingCount = schedule.filter(entry => calendarEntryState(entry, now) === 'Sedang berlangsung').length
  const upcomingCount = schedule.filter(entry => calendarEntryState(entry, now) === 'Berikutnya').length

  return (
    <div className="min-w-0 space-y-4">
      <header className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold text-indigo-800 sm:text-sm">{fullDate.format(dateStamp(date))}</p>
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-700">
                {zoneLabel(zone)}
              </span>
            </div>
            <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-slate-950 sm:text-3xl">Hari Ini</h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="#tugas-personal?baru=1" className={`${primaryButton} px-3.5 py-2`}>
              <span aria-hidden="true" className="text-base leading-none">+</span>
              Tambah tugas
            </a>
            <a href="#kalender" className={secondaryButton}>Kalender mingguan</a>
          </div>
        </div>

        <dl className="mt-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
            <dt className="text-xs font-semibold text-slate-600">Jadwal hari ini</dt>
            <dd className="mt-0.5 text-lg font-bold tracking-tight text-slate-950 tabular-nums">
              {week.data ? `${schedule.length} blok` : week.failed ? '—' : '…'}
            </dd>
            <p className="text-xs text-slate-600">
              {!week.data ? (week.failed ? 'Gagal memuat' : 'Memuat…')
                : schedule.length === 0 ? 'Belum ada blok'
                : ongoingCount > 0 ? `${ongoingCount} berlangsung · ${upcomingCount} berikutnya`
                : upcomingCount > 0 ? `${upcomingCount} berikutnya`
                : 'Semua sudah lewat'}
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
            <dt className="text-xs font-semibold text-slate-600">Durasi terjadwal</dt>
            <dd className="mt-0.5 text-lg font-bold tracking-tight text-slate-950 tabular-nums">
              {week.data ? (formatDuration(scheduledMinutes) || '0 menit') : week.failed ? '—' : '…'}
            </dd>
            <p className="text-xs text-slate-600">Total jam hari ini</p>
          </div>

          <div className={`col-span-2 rounded-xl border px-3 py-2.5 sm:col-span-1 ${tasks.data && overdueCount > 0
            ? 'border-rose-200 bg-rose-50/60'
            : tasks.data && unscheduledCount > 0
            ? 'border-amber-200 bg-amber-50/60'
            : 'border-slate-200 bg-slate-50'}`}>
            <dt className="text-xs font-semibold text-slate-600">Tugas aktif</dt>
            <dd className="mt-0.5 flex flex-wrap items-center gap-1.5 text-lg font-bold tracking-tight text-slate-950 tabular-nums">
              <span>{tasks.data ? `${activeTasks.length} tugas` : tasks.failed ? '—' : '…'}</span>
              {tasks.data && overdueCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-900">
                  <span aria-hidden="true">!</span>
                  {overdueCount} lewat deadline
                </span>
              )}
            </dd>
            <p className="text-xs text-slate-700">
              {!tasks.data ? (tasks.failed ? 'Gagal memuat' : 'Memuat…')
                : activeTasks.length === 0 ? 'Semua tugas selesai'
                : unscheduledCount > 0 ? `${unscheduledCount} perlu dijadwalkan`
                : 'Semua aktif terjadwal'}
            </p>
          </div>
        </dl>
      </header>

      <section aria-labelledby="today-agenda" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 id="today-agenda" className="text-lg font-semibold tracking-tight text-slate-950">Jadwal hari ini</h2>
            <p className="mt-0.5 text-xs text-slate-600">Urutan kronologis agenda tetap, sesi tugas personal, dan sesi tim · {zoneLabel(zone)}</p>
          </div>
          <a href="#kalender" className="text-sm font-semibold text-indigo-800 underline underline-offset-4">Buka kalender</a>
        </div>

        {week.failed ? (
          <div className="mt-4 flex flex-wrap items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5">
            <p role="alert" className="text-sm font-medium text-rose-900">Gagal memuat jadwal.</p>
            <button type="button" onClick={week.retry} className={secondaryButton}>Coba lagi</button>
          </div>
        ) : !week.data ? (
          <p role="status" className="mt-4 text-sm text-slate-600">Memuat jadwal…</p>
        ) : schedule.length === 0 ? (
          <div className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4">
            <p className="text-sm font-medium text-slate-800">Belum ada jadwal hari ini.</p>
            <p className="mt-1 text-xs text-slate-600">Gunakan Asisten AI di samping atau buka Kalender untuk menambah agenda tetap.</p>
          </div>
        ) : (
          <ol className="mt-4 space-y-3">
            {schedule.map(entry => {
              const state = calendarEntryState(entry, now)
              return (
                <li key={entry.id} className="grid gap-2 sm:grid-cols-[8.5rem_minmax(0,1fr)] sm:items-stretch sm:gap-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 tabular-nums sm:flex-col sm:items-end sm:justify-center sm:pr-1 sm:text-right">
                    <span>{calendarDayTime(entry, date, zone)}</span>
                    <span className="text-[11px] font-medium text-slate-500">{zoneLabel(zone)}</span>
                  </div>
                  <div className={`min-w-0 rounded-xl border p-3.5 transition-colors ${entryCardClass(entry.kind, state)}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-slate-600">
                          <EntryKindIcon kind={entry.kind} />
                          <span>{entryKind(entry)}</span>
                          {entry.kind === 'personal_task' && entry.priority && (
                            <span className={`ml-1 inline-flex rounded-full px-2 py-0.5 text-[11px] font-semibold ring-1 ring-inset ${priorities[entry.priority].badge}`}>
                              Prioritas {priorities[entry.priority].label}
                            </span>
                          )}
                        </div>
                        <h3 className="mt-1 text-sm font-semibold wrap-anywhere text-slate-950 sm:text-base">{entry.title}</h3>
                      </div>
                      <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${stateBadgeClass(state)}`}>
                        <span aria-hidden="true" className="text-[10px] leading-none">
                          {state === 'Sedang berlangsung' ? '●' : state === 'Berikutnya' ? '◷' : '✓'}
                        </span>
                        {state}
                      </span>
                    </div>
                  </div>
                </li>
              )
            })}
          </ol>
        )}

        {showUpcoming && (
          <section aria-labelledby="upcoming-agenda" className="mt-5 border-t border-slate-200 pt-4">
            <h3 id="upcoming-agenda" className="text-sm font-semibold text-slate-900">Agenda mendatang</h3>
            {upcoming.failed ? (
              <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 p-3">
                <p role="alert" className="text-sm text-rose-900">Gagal memuat agenda mendatang.</p>
                <button type="button" onClick={upcoming.retry} className={secondaryButton}>Coba lagi</button>
              </div>
            ) : upcoming.data === undefined ? (
              <p role="status" className="mt-2 text-sm text-slate-600">Memuat agenda mendatang…</p>
            ) : upcoming.data ? (
              <article className="mt-2.5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-indigo-800">
                    <time dateTime={upcoming.data.starts_at}>{fullDate.format(dateStamp(localDate(Date.parse(upcoming.data.starts_at), zone)))}</time>
                  </p>
                  <h4 className="mt-0.5 font-semibold wrap-anywhere text-slate-950">{upcoming.data.title}</h4>
                  <p className="mt-0.5 text-sm text-slate-700"><SessionTime slot={upcoming.data} zone={zone} /></p>
                </div>
                <a href={calendarLink(upcoming.data.starts_at, zone)} className={secondaryButton}>Lihat di Kalender</a>
              </article>
            ) : (
              <p className="mt-2 text-sm text-slate-600">Belum ada agenda mendatang.</p>
            )}
          </section>
        )}
      </section>

      <section aria-labelledby="attention-tasks" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 id="attention-tasks" className="text-lg font-semibold tracking-tight text-slate-950">Tugas perlu perhatian</h2>
              {needsAttention.length > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-900 ring-1 ring-inset ring-amber-200">
                  <span aria-hidden="true">•</span>
                  Perlu perhatian ({needsAttention.length})
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-slate-600">Diurutkan dari lewat deadline, prioritas tertinggi, lalu deadline terdekat.</p>
          </div>
          <a href="#tugas-personal" className="text-sm font-semibold text-indigo-800 underline underline-offset-4">Lihat semua tugas</a>
        </div>

        {tasks.failed ? (
          <div className="mt-4 flex flex-wrap items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 p-3.5">
            <p role="alert" className="text-sm font-medium text-rose-900">Gagal memuat tugas.</p>
            <button type="button" onClick={tasks.retry} className={secondaryButton}>Coba lagi</button>
          </div>
        ) : !tasks.data ? (
          <p role="status" className="mt-4 text-sm text-slate-600">Memuat tugas…</p>
        ) : needsAttention.length === 0 ? (
          <p className="mt-4 rounded-xl border border-dashed border-slate-200 bg-slate-50/70 p-4 text-sm text-slate-600">
            {tasks.data.length ? 'Tidak ada tugas aktif yang menunggu perhatian.' : 'Belum ada tugas. Tambah tugas untuk mulai menyusun jadwal.'}
          </p>
        ) : (
          <ul className="mt-4 space-y-2.5">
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
                <li key={task.id} className={`rounded-xl border p-3.5 ${overdue ? 'border-rose-200 bg-rose-50/40' : 'border-amber-200/80 bg-amber-50/20'}`}>
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 basis-48">
                      <div className="flex flex-wrap items-center gap-2">
                        <p className="font-semibold wrap-anywhere text-slate-950">{task.title}</p>
                        {overdue
                          ? <OverdueTaskBadge />
                          : <span className="inline-block rounded-full bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-900 ring-1 ring-inset ring-amber-200">Perlu perhatian</span>}
                      </div>
                      <p className="mt-1 text-xs text-slate-600 sm:text-sm">
                        <span>{task.session_count > 1 ? `${task.session_count} sesi × ` : ''}{formatDuration(task.duration_minutes)}</span>
                        {task.session_count > 1 && <span className="font-medium text-slate-800"> · {saved} dari {task.session_count} sesi terjadwal</span>}
                        {task.due_at
                          ? <>{' · Deadline '}<time dateTime={task.due_at}>{formatInstant(Date.parse(task.due_at), zone)} {zoneLabel(zone)}</time></>
                          : ' · Tanpa deadline'}
                      </p>
                    </div>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${priorities[task.priority].badge}`}>
                      Prioritas {priorities[task.priority].label}
                    </span>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <a
                      href={target}
                      aria-label={`${action} · ${task.title}`}
                      className={findTime
                        ? 'inline-flex min-h-[38px] items-center rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100 focus-visible:outline-2 focus-visible:outline-indigo-600'
                        : 'inline-flex min-h-[38px] items-center rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-600'}
                    >
                      {action}
                    </a>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
