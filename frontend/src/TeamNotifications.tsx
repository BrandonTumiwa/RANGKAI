import { useCallback, useEffect, useRef, useState } from 'react'
import { formatInstant, zoneLabel } from './personalTime'
import { secondaryButton } from './personalStyles'
import { teamRequest } from './teamRequest'

type DecisionKind = 'schedule' | 'replacement' | 'deadline'
type DecisionStatus = 'pending' | 'approved' | 'rejected' | 'conflict' | 'cancelled' | 'closed'
type Notification = {
  id: string; team_id: string; team_name: string; task_id: string; task_title: string
  source_id: string; created_at: string; read_at: string | null
} & ({ kind: DecisionKind; status: DecisionStatus }
  | { kind: 'assignment'; status: 'assigned' } | { kind: 'task_cancelled'; status: 'cancelled' })
type Inbox = { unread_count: number; items: Notification[] }

export type TeamTaskLink = { teamId: string; taskId: string; sourceId?: string }

const kindLabels: Record<DecisionKind, string> = {
  schedule: 'Usulan jadwal sesi', replacement: 'Usulan jadwal pengganti', deadline: 'Permintaan perpanjangan deadline',
}
const statusLabels: Record<DecisionStatus, string> = {
  pending: 'menunggu tinjauan', approved: 'disetujui', rejected: 'ditolak',
  conflict: 'bentrok', cancelled: 'dibatalkan', closed: 'ditutup',
}

function taskLink(item: Notification) {
  const params = new URLSearchParams({ tim: item.team_id, tugas: item.task_id })
  if (item.kind !== 'assignment' && item.kind !== 'task_cancelled') params.set('usulan', item.source_id)
  return '#tim?' + params
}

function notificationLabel(item: Notification) {
  if (item.kind === 'assignment') return 'Anda mendapat tugas baru'
  if (item.kind === 'task_cancelled') return 'Tugas dibatalkan'
  return `${kindLabels[item.kind]} ${statusLabels[item.status]}`
}

export function TeamNotifications({ token, zone, onRepeatLink }: { token: string; zone: string; onRepeatLink: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const loading = useRef<AbortController>(null)
  const marking = useRef<AbortController>(null)
  const [inbox, setInbox] = useState<Inbox>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [pendingRead, setPendingRead] = useState<string>()
  const [readError, setReadError] = useState('')

  const refresh = useCallback(async () => {
    loading.current?.abort()
    const request = new AbortController()
    loading.current = request
    try {
      const data = await teamRequest<Inbox>('/notifications', token, undefined, request.signal)
      if (!request.signal.aborted) {
        setInbox(data)
        setLoadFailed(false)
      }
    } catch {
      if (!request.signal.aborted) setLoadFailed(true)
    }
  }, [token])

  useEffect(() => {
    const refreshVisible = () => { if (document.visibilityState === 'visible') void refresh() }
    void refresh()
    const poll = window.setInterval(refreshVisible, 30_000)
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.clearInterval(poll)
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
      loading.current?.abort()
    }
  }, [refresh])
  useEffect(() => () => marking.current?.abort(), [])

  async function markRead(item: Notification) {
    if (marking.current) return
    const request = new AbortController()
    marking.current = request
    setPendingRead(item.id)
    setReadError('')
    try {
      const readAt = await teamRequest<string>(`/notifications/${item.id}/read`, token, {}, request.signal)
      if (request.signal.aborted) return
      loading.current?.abort()
      setInbox(current => {
        if (!current?.items.some(entry => entry.id === item.id && !entry.read_at)) return current
        return {
          unread_count: Math.max(0, current.unread_count - 1),
          items: current.items.map(entry => entry.id === item.id ? { ...entry, read_at: readAt } : entry),
        }
      })
      void refresh()
    } catch (error) {
      if (!request.signal.aborted) setReadError(error instanceof Error ? error.message : 'Gagal menandai notifikasi. Coba lagi.')
    } finally {
      if (marking.current === request) marking.current = null
      if (!request.signal.aborted) setPendingRead(undefined)
    }
  }

  async function markAllRead() {
    if (marking.current || !inbox?.unread_count) return
    const request = new AbortController()
    marking.current = request
    setPendingRead('all')
    setReadError('')
    try {
      const updated = await teamRequest<Inbox>('/notifications/read-all', token, {}, request.signal)
      if (request.signal.aborted) return
      loading.current?.abort()
      setInbox(updated)
      setLoadFailed(false)
      dialog.current?.querySelector<HTMLElement>('[role="status"]')?.focus()
    } catch {
      if (!request.signal.aborted) setReadError('Gagal menandai semua notifikasi. Coba lagi.')
    } finally {
      if (marking.current === request) marking.current = null
      if (!request.signal.aborted) setPendingRead(undefined)
    }
  }

  return <>
    <button
      type="button"
      className="relative inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
      aria-haspopup="dialog"
      aria-label={inbox?.unread_count ? `Notifikasi (${inbox.unread_count} belum dibaca)` : 'Notifikasi'}
      title="Notifikasi"
      onClick={() => {
        dialog.current?.showModal()
        void refresh()
      }}
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" fill="none" className="size-5">
        <path
          d="M10 3a4.5 4.5 0 0 0-4.5 4.5v2.3c0 .8-.3 1.6-.8 2.2l-.7.8h12l-.7-.8a3.5 3.5 0 0 1-.8-2.2V7.5A4.5 4.5 0 0 0 10 3Zm-1.8 11.5a2 2 0 0 0 3.6 0"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      <span className="sr-only">Notifikasi</span>
      {!!inbox?.unread_count && (
        <span className="absolute -top-1.5 -right-1.5 inline-flex min-w-5 items-center justify-center rounded-full bg-violet-600 px-1 text-[11px] leading-5 font-bold text-white ring-2 ring-white tabular-nums">
          {inbox.unread_count}
          <span className="sr-only"> belum dibaca</span>
        </span>
      )}
    </button>
    <dialog ref={dialog} aria-labelledby="team-inbox-heading"
      className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/40">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="team-inbox-heading" className="text-xl font-semibold">Notifikasi Tim</h2>
        <button type="button" className={secondaryButton} onClick={() => dialog.current?.close()}>Tutup</button>
      </div>
      {inbox && <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <p role="status" tabIndex={-1} className="text-sm text-slate-700">{inbox.unread_count} belum dibaca</p>
        {inbox.unread_count > 0 && (
          <button type="button" disabled={Boolean(pendingRead)} className={secondaryButton} onClick={() => void markAllRead()}>
            {pendingRead === 'all' ? 'Menandai…' : 'Tandai semua dibaca'}
          </button>
        )}
      </div>}
      {loadFailed && <div className="mt-3 flex flex-wrap items-center gap-2">
        <p role="alert" className="text-sm text-rose-800">Notifikasi gagal dimuat.</p>
        <button type="button" className={secondaryButton} onClick={() => void refresh()}>Coba lagi</button>
      </div>}
      {readError && <p role="alert" className="mt-3 text-sm text-rose-800">{readError}</p>}
      {!inbox && !loadFailed && <p role="status" className="mt-3 text-sm text-slate-600">Memuat notifikasi…</p>}
      {inbox?.items.length === 0 && <p className="mt-3 text-sm text-slate-600">Belum ada notifikasi.</p>}
      {!!inbox?.items.length && <ul className="mt-3 space-y-2">
        {inbox.items.map(item => <li key={item.id} className={`rounded-lg border p-3 text-sm ${item.read_at ? 'border-slate-200' : 'border-indigo-200 bg-indigo-50'}`}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="font-semibold">{notificationLabel(item)}</p>
            {!item.read_at && <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-900">Belum dibaca</span>}
          </div>
          <p className="mt-1 wrap-anywhere">{item.task_title} · {item.team_name}</p>
          <time dateTime={item.created_at} className="text-xs text-slate-600">{formatInstant(Date.parse(item.created_at), zone)} {zoneLabel(zone)}</time>
          <div className="mt-2 flex flex-wrap items-center gap-3">
            <a href={taskLink(item)} onClick={event => {
              dialog.current?.close()
              if (window.location.hash === event.currentTarget.hash && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey) {
                event.preventDefault()
                onRepeatLink()
              }
            }} aria-label={`Buka tugas ${item.task_title}`}
              className="font-semibold text-indigo-800 underline underline-offset-2">Buka tugas</a>
            {!item.read_at && <button type="button" aria-label={`Tandai dibaca · ${item.task_title}`}
              disabled={Boolean(pendingRead)} className={secondaryButton} onClick={() => void markRead(item)}>
              {pendingRead === item.id ? 'Menandai…' : 'Tandai dibaca'}
            </button>}
          </div>
        </li>)}
      </ul>}
    </dialog>
  </>
}
