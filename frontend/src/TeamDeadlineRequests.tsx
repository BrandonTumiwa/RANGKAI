import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import DateTimeField from './DateTimeField'
import { formatInstant, formInstant, zoneLabel } from './personalTime'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'
import type { TeamTask } from './TeamWorkspace'

export type DeadlineRequest = {
  id: string
  old_due_at: string
  proposed_due_at: string
  reason: string | null
  status: 'pending' | 'approved' | 'rejected' | 'closed'
  closed_reason: 'task_inactive' | 'deadline_changed' | null
  decided_at: string | null
  decided_by: string | null
}

type ReportError = (message: string) => void
const statusLabels = { pending: 'Menunggu persetujuan', approved: 'Disetujui', rejected: 'Ditolak', closed: 'Ditutup' }

export function canRequestDeadline(task: TeamTask) {
  return task.duration_minutes === null && !task.cancelled_at && task.work_status !== 'done'
}

function DeadlineTime({ value, zone }: { value: string; zone: string }) {
  return <time dateTime={value}>{formatInstant(Date.parse(value), zone)} {zoneLabel(zone)}</time>
}

function RequestSummary({ item, zone }: { item: DeadlineRequest; zone: string }) {
  return <div className="space-y-1">
    <p className="font-semibold">{statusLabels[item.status]}</p>
    <p>Deadline sebelumnya · <DeadlineTime value={item.old_due_at} zone={zone} /></p>
    <p>Deadline usulan · <DeadlineTime value={item.proposed_due_at} zone={zone} /></p>
    {item.reason && <p className="whitespace-pre-wrap wrap-anywhere">Alasan · {item.reason}</p>}
    {item.closed_reason === 'task_inactive' && <p>Tugas sudah tidak memenuhi syarat untuk perpanjangan.</p>}
    {item.closed_reason === 'deadline_changed' && <p>Deadline awal sudah berubah.</p>}
  </div>
}

export function TeamDeadlineRequests({ task, zone, canSend, canDecide, busy, nameOf, onSend, onDecide }: {
  task: TeamTask; zone: string; canSend: boolean; canDecide: boolean; busy: boolean; nameOf: (id: string) => string
  onSend: (due: string, reason: string, reportError: ReportError) => Promise<boolean>
  onDecide: (id: string, approve: boolean, reportError: ReportError) => Promise<boolean>
}) {
  const locked = useRef(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const pending = canRequestDeadline(task) ? task.deadline_requests.find(item => item.status === 'pending') : undefined
  const history = task.deadline_requests.filter(item => item.status !== 'pending')

  async function run(action: () => Promise<boolean>) {
    if (locked.current || busy) return
    locked.current = true
    setWorking(true)
    setError('')
    try {
      await action()
    } finally {
      locked.current = false
      setWorking(false)
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (working || busy) return
    const fields = new FormData(event.currentTarget)
    const due = formInstant(fields, 'proposedDue', zone)
    if (!due || Date.parse(due) <= Date.parse(task.due_at)) {
      setError('Pilih deadline usulan yang lebih lambat daripada deadline saat ini.')
      return
    }
    const reason = String(fields.get('reason') ?? '').trim()
    if (!reason) { setError('Isi alasan singkat untuk perpanjangan.'); return }
    void run(() => onSend(due, reason, setError))
  }

  if (!pending && !canSend && !history.length) return null
  return <section className="mt-3 space-y-2 text-sm" aria-label="Perpanjangan deadline">
    {pending ? <section data-deadline-review="" tabIndex={-1} aria-label="Permintaan perpanjangan deadline"
      className="rounded-lg border border-indigo-100 bg-indigo-50 p-3 focus-visible:outline-2 focus-visible:outline-indigo-600">
      <span className="inline-flex rounded-full bg-indigo-100 px-2.5 py-1 text-xs font-semibold text-indigo-900">{statusLabels.pending}</span>
      <dl className="mt-2 grid gap-2 sm:grid-cols-2">
        <div><dt className="font-semibold">Deadline saat ini</dt><dd><DeadlineTime value={task.due_at} zone={zone} /></dd></div>
        <div><dt className="font-semibold">Deadline usulan</dt><dd><DeadlineTime value={pending.proposed_due_at} zone={zone} /></dd></div>
      </dl>
      {pending.reason && <p className="mt-2 whitespace-pre-wrap wrap-anywhere">Alasan · {pending.reason}</p>}
      {canDecide && <div className="mt-3 flex flex-wrap gap-2">
        <button type="button" className={primaryButton} disabled={working || busy}
          onClick={() => void run(() => onDecide(pending.id, true, setError))}>Setujui</button>
        <button type="button" className={secondaryButton} disabled={working || busy}
          onClick={() => void run(() => onDecide(pending.id, false, setError))}>Tolak</button>
      </div>}
    </section> : canSend && <details>
      <summary className={`${primaryButton} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
        Minta perpanjangan deadline
      </summary>
      <form className="mt-2 max-w-sm" onSubmit={submit}>
        <fieldset className="space-y-2" disabled={working || busy}>
          <p>Deadline saat ini · <DeadlineTime value={task.due_at} zone={zone} /></p>
          <DateTimeField name="proposedDue" label={`Deadline usulan (${zoneLabel(zone)})`} zone={zone} />
          <label className="block font-medium">Alasan singkat
            <textarea name="reason" required maxLength={300} rows={2} className={inputClass} />
          </label>
          <button className={primaryButton}>{working ? 'Mengirim…' : 'Kirim permintaan'}</button>
        </fieldset>
      </form>
    </details>}
    {error && <p role="alert" className="rounded bg-rose-50 p-2 text-rose-900">{error}</p>}
    {history.length > 0 && <details>
      <summary className="cursor-pointer rounded font-semibold focus-visible:outline-2 focus-visible:outline-indigo-600">Riwayat perpanjangan deadline</summary>
      <ul className="mt-2 space-y-2">
        {history.map(item => <li key={item.id} data-team-history-id={item.id} tabIndex={-1} className="rounded bg-slate-50 p-2">
          <RequestSummary item={item} zone={zone} />
          {item.decided_at && <p className="mt-1 text-slate-600">
            {item.decided_by && <>{nameOf(item.decided_by)} · </>}<DeadlineTime value={item.decided_at} zone={zone} />
          </p>}
        </li>)}
      </ul>
    </details>}
  </section>
}
