import { useEffect, useRef, useState } from 'react'
import { primaryButton, secondaryButton } from './personalStyles'
import { SessionTime } from './ScheduleResult'
import type { ChangedSchedule, SavedSession } from './ScheduleResult'
import { TaskTimeSearch } from './TaskTimeSearch'

type Props = {
  taskId: string
  title: string
  sessionCount: number
  duration: number
  dueAt: string | null
  token: string
  zone: string
  onChanged: (result: ChangedSchedule) => void
  onRefresh: () => void
  canSearch: boolean
  onFindMissing: () => void
}

function orderSessions(sessions: SavedSession[]) {
  return sessions.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at))
}

export default function PersonalSchedule({ taskId, title, sessionCount, duration, dueAt, token, zone, onChanged, onRefresh, onFindMissing, canSearch }: Props) {
  const url = `/api/personal-tasks/${taskId}/schedule`
  const [sessions, setSessions] = useState<SavedSession[]>()
  const [selection, setSelection] = useState<{ id: string; action: 'move' | 'cancel' }>()
  const [reload, setReload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [notice, setNotice] = useState('')
  const cancellation = useRef<AbortController>(null)

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(url, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal, cache: 'no-store' })
        if (!response.ok) throw new Error('Unable to read schedule')
        const result: SavedSession[] = await response.json()
        if (!controller.signal.aborted) setSessions(orderSessions(result))
      } catch {
        if (!controller.signal.aborted) setIssue('Jadwal gagal dimuat. Coba muat ulang sesi.')
      }
    }
    void load()
    return () => controller.abort()
  }, [token, url, reload])

  useEffect(() => () => cancellation.current?.abort(), [])

  function refresh() {
    setSelection(undefined)
    setSessions(undefined)
    setIssue('')
    setNotice('')
    setReload(value => value + 1)
    onRefresh()
  }

  function select(id: string, action: 'move' | 'cancel') {
    setSelection(current => current?.id === id && current.action === action ? undefined : { id, action })
    setIssue('')
    setNotice('')
  }

  function applyChange(id: string, result: ChangedSchedule) {
    setSessions(current => orderSessions([
      ...(current ?? []).filter(item => item.id !== id), ...(result.session ? [result.session] : []),
    ]))
    setSelection(undefined)
    setBusy(false)
    setIssue('')
    setNotice(result.session ? 'Jadwal sesi berhasil dipindah.' : 'Jadwal sesi dibatalkan. Tugas tetap tersedia.')
    setReload(value => value + 1)
    onChanged(result)
  }

  async function cancel(session: SavedSession) {
    if (busy || cancellation.current) return
    const controller = new AbortController()
    cancellation.current = controller
    setBusy(true)
    setIssue('')
    try {
      const response = await fetch(`${url}/${session.id}/cancel`, {
        method: 'POST', signal: controller.signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ current: session }),
      })
      if (!response.ok) {
        if (!controller.signal.aborted) setIssue(response.status === 404 || response.status === 409
          ? 'Jadwal sesi sudah berubah. Muat ulang sesi.' : 'Jadwal belum dibatalkan. Coba lagi.')
        return
      }
      const result: ChangedSchedule = await response.json()
      if (!controller.signal.aborted) applyChange(session.id, result)
    } catch {
      if (!controller.signal.aborted) setIssue('Pembatalan belum terkonfirmasi. Muat ulang sesi untuk memeriksa jadwal.')
    } finally {
      if (!controller.signal.aborted) {
        cancellation.current = null
        setBusy(false)
      }
    }
  }

  const remaining = sessions ? Math.max(0, sessionCount - sessions.length) : 0

  return (
    <section id={`kelola-${taskId}`} aria-label={`Kelola jadwal ${title}`} className="mx-4 mb-4 rounded-lg border border-slate-200 bg-slate-50 p-4 sm:mx-6">
      <h3 className="font-semibold">Kelola jadwal</h3>
      {sessions && <p className="mt-1 text-sm text-slate-600">{sessions.length} dari {sessionCount} sesi terjadwal</p>}
      {!sessions && !issue && <p role="status" className="mt-2 text-sm text-slate-600">Memuat sesi…</p>}
      {issue && <div className="mt-2 flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-rose-700">{issue}</p>
        <button type="button" disabled={busy} onClick={refresh} className={secondaryButton}>Muat ulang sesi</button>
      </div>}
      {notice && <p role="status" className="mt-2 text-sm font-medium text-emerald-800">{notice}</p>}
      {sessions && sessions.length > 0 && (
        <ul className="mt-3 space-y-2">
          {sessions.map((session, index) => {
            const selected = selection?.id === session.id ? selection.action : undefined
            const sessionUrl = `${url}/${session.id}`
            return (
              <li key={session.id} className="rounded-lg border border-slate-200 bg-white px-3 py-3 text-sm">
                <p className="font-semibold">{sessionCount > 1 ? `Sesi ${index + 1}` : 'Sesi tersimpan'}</p>
                <p className="mt-1 text-slate-700"><SessionTime slot={session} zone={zone} /></p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {canSearch && <button type="button" disabled={busy} aria-expanded={selected === 'move'} onClick={() => select(session.id, 'move')} className={secondaryButton}>Jadwalkan ulang</button>}
                  <button type="button" disabled={busy} aria-expanded={selected === 'cancel'} onClick={() => select(session.id, 'cancel')} className={`${secondaryButton} text-rose-800`}>Batalkan jadwal</button>
                </div>
                {selected === 'move' && <div className="mt-3">
                  <TaskTimeSearch id={`pindah-${session.id}`} token={token} zone={zone}
                    duration={duration} dueAt={dueAt}
                    url={`${sessionUrl}/slot-suggestion`} onSavingChange={setBusy}
                    move={{ url: sessionUrl, current: session, onChanged: result => applyChange(session.id, result), onStale: refresh }} />
                </div>}
                {selected === 'cancel' && <div className="mt-3 rounded-lg bg-rose-50 p-3 text-rose-950">
                  <p>Batalkan sesi {index + 1} pada <SessionTime slot={session} zone={zone} />? Tugas tetap tersedia.</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <button type="button" disabled={busy} onClick={() => void cancel(session)} className={primaryButton}>{busy ? 'Membatalkan…' : 'Konfirmasi pembatalan'}</button>
                    <button type="button" disabled={busy} onClick={() => setSelection(undefined)} className={secondaryButton}>Pertahankan jadwal</button>
                  </div>
                </div>}
              </li>
            )
          })}
        </ul>
      )}
      {remaining > 0 && canSearch && <button type="button" disabled={busy} onClick={onFindMissing} className={`${primaryButton} mt-3`}>Cari waktu untuk {remaining} sesi tersisa</button>}
    </section>
  )
}
