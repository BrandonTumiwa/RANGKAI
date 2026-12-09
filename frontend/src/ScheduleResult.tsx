import { useEffect, useRef, useState } from 'react'
import { primaryButton, secondaryButton } from './personalStyles'

export type Suggestion = {
  task: { id: string; title: string } | null
  slots: { starts_at: string; ends_at: string }[]
  requested_sessions: number
  missing_sessions: number
  message: string | null
}

type SavedSchedule = {
  already_saved: boolean
  starts_at: string
  session_count: number
}

type SaveIssue = { message: string; action: 'search' | 'calendar' | 'retry' }

const timeZone = 'Asia/Jakarta'
const dateFormatter = new Intl.DateTimeFormat('id-ID', { timeZone, dateStyle: 'medium' })
const clockFormatter = new Intl.DateTimeFormat('id-ID', { timeZone, timeStyle: 'short' })
const clockSecondsFormatter = new Intl.DateTimeFormat('id-ID', { timeZone, timeStyle: 'medium' })

function clock(date: Date) {
  const formatter = date.getUTCSeconds() ? clockSecondsFormatter : clockFormatter
  return formatter.format(date)
}

function calendarLink(startsAt: string) {
  const date = new Date(Date.parse(startsAt) + 7 * 60 * 60 * 1000).toISOString().slice(0, 10)
  return `#kalender?date=${date}`
}

export function ScheduleResult({
  suggestion, token, onRetry, onSavingChange,
}: {
  suggestion: Suggestion
  token: string
  onRetry: () => void
  onSavingChange: (saving: boolean) => void
}) {
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState<SavedSchedule>()
  const [issue, setIssue] = useState<SaveIssue>()
  const request = useRef<AbortController>(null)
  const complete = suggestion.slots.length === suggestion.requested_sessions && suggestion.missing_sessions === 0

  useEffect(() => () => request.current?.abort(), [])

  async function save() {
    if (!suggestion.task || !complete || saved || request.current) return
    const controller = new AbortController()
    request.current = controller
    setIssue(undefined)
    setSaving(true)
    onSavingChange(true)
    try {
      const response = await fetch(`/api/personal-tasks/${suggestion.task.id}/schedule`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slots: suggestion.slots }),
        signal: controller.signal,
      })
      if (response.ok) {
        const result: SavedSchedule = await response.json()
        if (!controller.signal.aborted) setSaved(result)
        return
      }

      const body = await response.json().catch(() => null)
      if (controller.signal.aborted) return
      const code = body?.detail?.code
      if (code === 'calendar_conflict' || code === 'schedule_invalid') {
        setIssue({ message: body.detail.message, action: 'search' })
      } else if (code === 'task_already_scheduled') {
        setIssue({ message: body.detail.message, action: 'calendar' })
      } else if (response.status === 404) {
        setIssue({ message: 'Tugas tidak lagi tersedia. Muat ulang daftar tugas.', action: 'search' })
      } else {
        throw new Error('Schedule save failed')
      }
    } catch {
      if (!controller.signal.aborted) setIssue({ message: 'Jadwal gagal disimpan. Silakan coba lagi.', action: 'retry' })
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
      {suggestion.slots.length > 0 && (
        <>
          <p className="mt-1 font-semibold text-indigo-900">
            {complete ? `Usulan waktu · ${suggestion.requested_sessions} sesi` : `${suggestion.slots.length} dari ${suggestion.requested_sessions} sesi ditemukan`}
          </p>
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
                    <time dateTime={slot.starts_at}>{clock(start)}</time>
                    {' – '}
                    <time dateTime={slot.ends_at}>{startDate !== endDate && `${endDate}, `}{clock(end)}</time>
                    {' WIB'}
                  </p>
                </li>
              )
            })}
          </ul>
        </>
      )}
      {suggestion.slots.length === 0 && suggestion.message && <p role="status" className="mt-2">{suggestion.message}</p>}

      <div className="mt-4 space-y-2">
        {!complete && (
          <>
            <button type="button" onClick={onRetry} className={secondaryButton}>Perluas rentang pencarian</button>
          </>
        )}
        {!suggestion.task && suggestion.slots.length > 0 && (
          <p><a href="#tugas-personal?baru=1" className="font-semibold text-indigo-800 underline">Buat tugas</a> terlebih dahulu agar usulan bisa disimpan.</p>
        )}
        {complete && suggestion.task && !saved && (!issue || issue.action === 'retry') && (
          <button type="button" onClick={save} disabled={saving} className={primaryButton}>
            {saving ? 'Menyimpan…' : 'Simpan ke Kalender'}
          </button>
        )}
        {issue && (
          <>
            <p role="alert" className="text-rose-700">{issue.message}</p>
            {issue.action === 'search' && (
              <button type="button" onClick={onRetry} className={secondaryButton}>Cari waktu lagi</button>
            )}
            {issue.action === 'calendar' && <a href="#kalender" className={secondaryButton}>Lihat di Kalender</a>}
          </>
        )}
        {saved && (
          <>
            <p role="status" className="font-semibold text-emerald-800">
              {saved.session_count} sesi {saved.already_saved ? 'sudah ada di kalender.' : 'berhasil disimpan ke kalender.'}
            </p>
            <a href={calendarLink(saved.starts_at)} className={secondaryButton}>Lihat di Kalender</a>
          </>
        )}
      </div>
    </section>
  )
}
