import { addDays, dateStamp, formatClock, formatInstant, localDate, mondayOf, zoneLabel } from './personalTime'
import { secondaryButton } from './personalStyles'
import type { TaskDestination, TeamTask } from './TeamWorkspace'
import { TeamCancelledBadge, TeamWorkStatusBadge } from './TeamProgress'

const weekLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'medium' })
const dayLabel = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'short' })

type Deadline = { task: TeamTask; instant: number }

function DeadlineList({ entries, zone, nameOf, onOpenTask }: {
  entries: Deadline[]; zone: string; nameOf: (id: string) => string; onOpenTask: (taskId: string) => void
}) {
  return <ul className="space-y-1">
    {entries.map(({ task, instant }) => <li key={task.id}>
      <button type="button" className="grid w-full min-w-0 gap-0.5 rounded-md border border-amber-200 bg-white px-2 py-1.5 text-left text-sm hover:bg-amber-50 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-amber-700"
        onClick={() => onOpenTask(task.id)}>
        <span className="text-xs font-semibold tabular-nums text-amber-950">Deadline <time dateTime={task.due_at}>{formatClock(instant, zone)}</time></span>
        <span className="font-semibold wrap-anywhere">{task.title}</span>
        <span className="text-xs text-slate-700 wrap-anywhere">{nameOf(task.assignee_id)}</span>
        {task.work_status === 'done' && <TeamWorkStatusBadge status={task.work_status} />}
      </button>
    </li>)}
  </ul>
}

export function TeamCalendar({ tasks, nameOf, zone, week, onWeekChange, onOpenTask, userId, isLeader }: {
  tasks: TeamTask[]; nameOf: (id: string) => string; zone: string; week: string; onWeekChange: (week: string) => void
  onOpenTask: (taskId: string, target?: TaskDestination) => void
  userId: string; isLeader: boolean
}) {
  const nextWeek = addDays(week, 7)
  const days = Array.from({ length: 7 }, (_, index) => addDays(week, index))
  const entries = tasks.flatMap(task => {
    if (!task.slot) return []
    const start = Date.parse(task.slot.starts_at)
    const end = Date.parse(task.slot.ends_at)
    const startDay = localDate(start, zone)
    const endDay = localDate(end, zone)
    if (startDay >= nextWeek || localDate(end - 1, zone) < week) return []
    return [{ task, start, end, day: startDay < week ? week : startDay,
      time: `${startDay < week ? formatInstant(start, zone) : formatClock(start, zone)}–${startDay === endDay ? formatClock(end, zone) : formatInstant(end, zone)}` }]
  }).sort((a, b) => a.start - b.start || a.task.id.localeCompare(b.task.id))
  const deadlines = tasks.filter(task => !task.cancelled_at).map(task => {
    const instant = Date.parse(task.due_at)
    return { task, instant, day: localDate(instant, zone) }
  }).filter(item => item.day >= week && item.day < nextWeek)
    .sort((a, b) => a.instant - b.instant || a.task.id.localeCompare(b.task.id))

  return (
    <section aria-label="Kalender Tim" className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 p-4">
        <div>
          <h2 className="font-semibold">{weekLabel.formatRange(dateStamp(week), dateStamp(addDays(week, 6)))}</h2>
          <p className="text-sm text-slate-600">Deadline dan sesi disetujui · {zoneLabel(zone)}</p>
          <ul className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-700" aria-label="Keterangan penanda kalender">
            <li className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-xs border border-amber-200 bg-amber-100" />
              Deadline
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-xs border border-indigo-200 border-l-2 border-l-indigo-600 bg-indigo-50" />
              Sesi aktif
            </li>
            <li className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className="size-2.5 rounded-xs border border-amber-200 border-l-2 border-l-violet-600 bg-amber-50" />
              Terdampak / menunggu pengganti
            </li>
          </ul>
        </div>
        <div className="flex flex-wrap gap-2" aria-label="Navigasi pekan Tim" role="group">
          <button type="button" className={secondaryButton} aria-label="Pekan sebelumnya" onClick={() => onWeekChange(addDays(week, -7))}>‹</button>
          <button type="button" className={secondaryButton} onClick={() => onWeekChange(mondayOf(localDate(Date.now(), zone)))}>Pekan ini</button>
          <button type="button" className={secondaryButton} aria-label="Pekan berikutnya" onClick={() => onWeekChange(nextWeek)}>›</button>
        </div>
      </header>
      {entries.length === 0 && deadlines.length === 0 ? <p className="p-5 text-sm text-slate-600">Tidak ada deadline atau sesi untuk pilihan ini pada pekan tersebut.</p> : (
        <ol className="grid gap-px bg-slate-200 xl:grid-cols-7">
          {days.map(day => {
            const items = entries.filter(entry => entry.day === day)
            const due = deadlines.filter(entry => entry.day === day)
            const activeDue = due.filter(({ task }) => task.work_status !== 'done')
            const doneDue = due.filter(({ task }) => task.work_status === 'done')
            return <li key={day} className={`min-w-0 bg-white xl:min-h-32 ${items.length || due.length ? '' : 'hidden xl:block'}`}>
              <h3 className="border-b border-slate-100 bg-slate-50 px-3 py-2 text-xs font-semibold capitalize">{dayLabel.format(dateStamp(day))}</h3>
              {due.length > 0 && <section className="border-b border-amber-200 bg-amber-50/60 p-2">
                <h4 className="px-1 pb-1 text-xs font-semibold text-amber-950">Deadline</h4>
                {activeDue.length > 0 && <DeadlineList entries={activeDue} zone={zone} nameOf={nameOf} onOpenTask={onOpenTask} />}
                {doneDue.length > 0 && <details className="mt-1">
                  <summary className="cursor-pointer rounded px-1 py-1.5 text-sm font-semibold text-amber-950 focus-visible:outline-2 focus-visible:outline-amber-700">
                    Lihat {doneDue.length} deadline selesai
                  </summary>
                  <DeadlineList entries={doneDue} zone={zone} nameOf={nameOf} onOpenTask={onOpenTask} />
                </details>}
              </section>}
              {items.length > 0 && <section className="p-2">
              <h4 className="px-1 pb-1 text-xs font-semibold text-slate-700">Sesi disetujui</h4>
              <ul className="space-y-2.5">
                {items.map(({ task, start, end, time }) => {
                  const pending = task.proposals.find(proposal => proposal.status === 'pending')
                  const replacementPending = Boolean(pending?.old_starts_at && pending.old_ends_at
                    && Date.parse(pending.old_starts_at) === start && Date.parse(pending.old_ends_at) === end)
                  const needsReplacement = Boolean(!replacementPending && task.unavailability && task.work_status !== 'done' && !task.cancelled_at)
                  const affected = replacementPending || needsReplacement
                  const lastProposal = task.proposals[0]
                  const retryIssue = needsReplacement && !pending && (lastProposal?.status === 'conflict' || lastProposal?.status === 'rejected')
                    ? lastProposal.status
                    : null
                  const action = replacementPending && isLeader ? 'Tinjau usulan'
                    : !pending && task.assignee_id === userId && task.work_status !== 'done' ? 'Cari waktu pengganti' : 'Lihat tugas'
                  const stripeColor = replacementPending
                    ? 'bg-violet-600'
                    : needsReplacement
                    ? 'bg-amber-900'
                    : 'bg-indigo-600'
                  return <li key={task.id} className={`relative overflow-hidden rounded-lg border py-2.5 pr-2.5 pl-3.5 text-sm ${affected
                    ? 'border-amber-200 bg-amber-50/40'
                    : 'border-indigo-200 bg-indigo-50/60'}`}>
                  <span aria-hidden="true" className={`absolute inset-y-0 left-0 w-1 ${stripeColor}`} />
                  <time dateTime={new Date(start).toISOString()} className="block text-xs font-medium tabular-nums text-indigo-800 wrap-anywhere">{time}</time>
                  <p className="mt-1 leading-snug font-semibold wrap-anywhere">{task.title}</p>
                  <p className="mt-0.5 text-xs text-slate-700 wrap-anywhere">{nameOf(task.assignee_id)}</p>
                  {affected && <div className="mt-2 space-y-1.5 border-t border-amber-200 pt-2">
                    <span className={`inline-block max-w-full rounded-md px-2 py-0.5 text-[11px] leading-snug font-semibold whitespace-normal ${replacementPending
                      ? 'bg-violet-100 text-violet-900'
                      : 'bg-amber-100 text-amber-900'}`}>
                      {replacementPending ? 'Pengganti menunggu persetujuan' : 'Perlu pengganti'}
                    </span>
                    {retryIssue && (
                      <p className="text-xs leading-snug text-slate-700">
                        {retryIssue === 'conflict' ? 'Bentrok · Waktu usulan tidak tersedia.' : 'Usulan terakhir ditolak.'}
                      </p>
                    )}
                    <button type="button" className="block rounded py-0.5 text-left text-xs font-semibold text-indigo-900 underline underline-offset-2 wrap-anywhere focus-visible:outline-2 focus-visible:outline-indigo-600"
                      onClick={() => onOpenTask(task.id, action === 'Tinjau usulan' ? 'review' : action === 'Cari waktu pengganti' ? 'replacement' : 'detail')}>{action}</button>
                  </div>}
                  {task.work_status === 'done' && <div className="mt-1.5"><TeamWorkStatusBadge status={task.work_status} /></div>}
                  {task.cancelled_at && <div className="mt-1.5"><TeamCancelledBadge /></div>}
                </li>
                })}
              </ul>
              </section>}
            </li>
          })}
        </ol>
      )}
    </section>
  )
}
