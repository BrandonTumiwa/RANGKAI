import { useEffect, useRef, useState } from 'react'
import { primaryButton, secondaryButton } from './personalStyles'
import { calendarLink, formatClock, formatInstant, localDate, zoneLabel } from './personalTime'

export type Slot = { starts_at: string; ends_at: string }

export type SavedSession = Slot & { id: string; personal_task_id: string }

export type ChangedSchedule = {
  session: SavedSession | null
  scheduled_sessions: number
  first_scheduled_at: string | null
}

export type SessionMove = {
  url: string
  current: SavedSession
  onChanged: (result: ChangedSchedule) => void
  onStale: () => void
}

export type Suggestion = {
  task: { id: string; title: string } | null
  slots: Slot[]
  requested_sessions: number
  missing_sessions: number
  time_zone: string
  message: string | null
  notice?: string | null
}

export type SavedSchedule = {
  already_saved: boolean
  starts_at: string
  session_count: number
}

type SaveIssue = { message: string; action: 'search' | 'calendar' | 'retry' | 'refresh' }

export function SessionTime({ slot, zone, showZone = true }: { slot: Slot; zone: string; showZone?: boolean }) {
  const start = Date.parse(slot.starts_at)
  const end = Date.parse(slot.ends_at)
  return (
    <span className="tabular-nums">
      <time dateTime={slot.starts_at}>{formatInstant(start, zone)}</time>
      {' – '}
      <time dateTime={slot.ends_at}>{localDate(start, zone) === localDate(end, zone) ? formatClock(end, zone) : formatInstant(end, zone)}</time>
      {showZone && ` ${zoneLabel(zone)}`}
    </span>
  )
}

export function ScheduleResult({
  suggestion, token, zone, onRetry, onSavingChange, onSaved, onCancel, move, editableRange = false,
  saveLabel = 'Simpan ke Kalender', retryLabel = 'Cari waktu lagi',
}: {
  suggestion: Suggestion
  token: string
  zone: string
  onRetry: () => void
  onSavingChange: (saving: boolean) => void
  onSaved?: (result: SavedSchedule) => void
  onCancel?: () => void
  move?: SessionMove
  editableRange?: boolean
  saveLabel?: string
  retryLabel?: string
}) {
  const timeZone = zone
  const dateFormatter = new Intl.DateTimeFormat('id-ID', { timeZone, dateStyle: 'medium' })
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<SavedSchedule>()
  const [issue, setIssue] = useState<SaveIssue>()
  const request = useRef<AbortController>(null)
  const complete = suggestion.slots.length === suggestion.requested_sessions && suggestion.missing_sessions === 0
  const replacement = suggestion.slots[0]
  const sameTime = move && replacement && Date.parse(move.current.starts_at) === Date.parse(replacement.starts_at)

  useEffect(() => () => request.current?.abort(), [])

  async function save() {
    if (!suggestion.task || !complete || saved || request.current || sameTime) return
    const controller = new AbortController()
    request.current = controller
    setIssue(undefined)
    setSaving(true)
    onSavingChange(true)
    try {
      const body = move ? { current: move.current, replacement, time_zone: suggestion.time_zone ?? zone }
        : { slots: suggestion.slots, time_zone: suggestion.time_zone ?? zone }
      const response = await fetch(move ? `${move.url}/move` : `/api/personal-tasks/${suggestion.task.id}/schedule`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      if (response.ok) {
        if (move) {
          const result: ChangedSchedule = await response.json()
          if (!controller.signal.aborted) move.onChanged(result)
          return
        }
        const result: SavedSchedule = await response.json()
        if (!controller.signal.aborted) {
          setSaved(result)
          onSaved?.(result)
        }
        return
      }

      const failure = await response.json().catch(() => null)
      if (controller.signal.aborted) return
      const code = failure?.detail?.code
      if (code === 'calendar_conflict' || code === 'schedule_invalid' || code === 'session_count_changed' || code === 'slot_expired' || code === 'task_completed') {
        setIssue({ message: failure.detail.message, action: 'search' })
      } else if (move && (code === 'session_changed' || response.status === 404)) {
        setIssue({ message: 'Jadwal sesi sudah berubah. Muat ulang sesi sebelum melanjutkan.', action: 'refresh' })
      } else if (code === 'task_already_scheduled') {
        setIssue({ message: failure.detail.message, action: 'calendar' })
      } else if (response.status === 404) {
        setIssue({ message: 'Tugas tidak lagi tersedia. Muat ulang daftar tugas.', action: 'search' })
      } else {
        throw new Error('Schedule save failed')
      }
    } catch {
      if (!controller.signal.aborted) setIssue(move
        ? { message: 'Pemindahan belum terkonfirmasi. Muat ulang sesi untuk memeriksa jadwal.', action: 'refresh' }
        : { message: 'Jadwal gagal disimpan. Silakan coba lagi.', action: 'retry' })
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setSaving(false)
        onSavingChange(false)
      }
    }
  }

  return (
    <section aria-label="Usulan jadwal" className="mt-4 border-t border-indigo-100 pt-4 text-sm text-slate-700">
      {suggestion.task && <h3 className="text-base font-semibold wrap-anywhere text-slate-900">{suggestion.task.title}</h3>}
      {suggestion.notice && <p role="status" className="mt-2">{suggestion.notice}</p>}
      {move && replacement && (
        <div className="mt-2 rounded-lg border border-slate-200 bg-white p-3">
          <p className="font-semibold">Jadwal lama</p>
          <SessionTime slot={move.current} zone={zone} />
        </div>
      )}
      {suggestion.slots.length > 0 && (
        <>
          <p role="status" className="mt-1 font-semibold text-indigo-900">
            {move ? 'Usulan jadwal baru' : complete ? `Usulan waktu · ${suggestion.requested_sessions} sesi`
              : `${suggestion.slots.length} dari ${suggestion.requested_sessions} sesi ditemukan · ${suggestion.missing_sessions} sesi masih kurang.`}
          </p>
          {!complete && editableRange && <p className="mt-1">Perluas rentang tanggal atau jam pencarian di atas, lalu pilih Cari slot.</p>}
          <ul className="mt-3 space-y-2">
            {suggestion.slots.map(slot => {
              const start = new Date(slot.starts_at)
              const end = new Date(slot.ends_at)
              const startDate = dateFormatter.format(start)
              const endDate = dateFormatter.format(end)
              return (
                <li key={slot.starts_at} className="rounded-lg border border-slate-200 bg-white px-3 py-2.5">
                  <p className="font-semibold text-slate-900">{startDate}</p>
                  <p className="mt-0.5 tabular-nums">
                    <time dateTime={slot.starts_at}>{formatClock(start.getTime(), zone)}</time>
                    {' – '}
                    <time dateTime={slot.ends_at}>{startDate !== endDate && `${endDate}, `}{formatClock(end.getTime(), zone)}</time>
                    {' '}{zoneLabel(zone)}
                  </p>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {suggestion.slots.length === 0 && suggestion.message && <p role="status" className="mt-2">{suggestion.message}</p>}

      <div className="mt-4 space-y-2">
        {!complete && !editableRange && (
          <>
            <button type="button" onClick={onRetry} className={secondaryButton}>Ubah rentang pencarian</button>
          </>
        )}
        {!suggestion.task && suggestion.slots.length > 0 && (
          <p><a href="#tugas-personal?baru=1" className="font-semibold text-indigo-800 underline">Buat tugas</a> terlebih dahulu agar usulan bisa disimpan.</p>
        )}
        {sameTime && <p role="status">Usulan jatuh pada jam yang sama. Ubah rentang pencarian untuk memindahkan sesi.</p>}
        {complete && suggestion.task && !sameTime && !saved && (!issue || issue.action === 'retry') && (
          <button type="button" onClick={save} disabled={saving} className={primaryButton}>
            {saving ? 'Menyimpan…' : move ? 'Konfirmasi jadwal baru' : saveLabel}
          </button>
        )}
        {issue && (
          <>
            <p role="alert" className="text-rose-700">{issue.message}</p>
            {issue.action === 'search' && (
              <button type="button" onClick={onRetry} className={secondaryButton}>{retryLabel}</button>
            )}
            {issue.action === 'calendar' && <a href="#kalender" className={`${secondaryButton} inline-flex items-center`}>Lihat di Kalender</a>}
            {issue.action === 'refresh' && <button type="button" onClick={move?.onStale} className={secondaryButton}>Muat ulang sesi</button>}
          </>
        )}
        {saved && (
          <>
            <p role="status" className="font-semibold text-emerald-800">
              {suggestion.slots.length} sesi {saved.already_saved ? 'sudah ada di kalender.' : 'berhasil disimpan ke kalender.'}
            </p>
            <a href={calendarLink(saved.starts_at, zone)} className={`${secondaryButton} inline-flex items-center`}>Lihat di Kalender</a>
          </>
        )}
        {onCancel && !saved && (
          <button type="button" onClick={onCancel} disabled={saving} className={`${secondaryButton} ml-2`}>Batal konfirmasi</button>
        )}
      </div>
    </section>
  )
}
