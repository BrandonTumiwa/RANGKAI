import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { formatDuration, formatInstant, localDate, zoneLabel } from './personalTime'
import { ClockField, formClock } from './ClockField'
import { inputClass, primaryButton } from './personalStyles'
import { ScheduleResult } from './ScheduleResult'
import type { SavedSchedule, SessionMove, Suggestion } from './ScheduleResult'

type TaskTimeSearchProps = {
  url: string; token: string; zone: string; id: string; requestedSessions?: number; duration: number; dueAt: string | null
  onSaved?: (result: SavedSchedule) => void; move?: SessionMove; onSavingChange?: (saving: boolean) => void;
}

type SearchField = 'start_date' | 'end_date' | 'available_from' | 'available_until'

export function TaskTimeSearch({ url, token, zone, id, requestedSessions = 1, duration, dueAt, onSaved, move, onSavingChange }: TaskTimeSearchProps) {
  const multiSession = !move && requestedSessions > 1
  const [severalDays, setSeveralDays] = useState(false)
  const dateRange = multiSession || severalDays
  const now = Date.now()
  const initialDate = localDate(move ? Math.max(Date.parse(move.current.starts_at), now) : now, zone)
  const [searching, setSearching] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const [suggestion, setSuggestion] = useState<Suggestion>()
  const [error, setError] = useState('')
  const [errorField, setErrorField] = useState<SearchField>()
  const [stale, setStale] = useState(false)
  const request = useRef<AbortController>(null)

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (!searching && errorField) {
      form.current?.querySelector<HTMLElement>(`[name="${errorField}"], [data-clock-field="${errorField}"]`)?.focus()
    }
  }, [errorField, searching])

  function reportError(message: string, field?: SearchField) {
    setError(message)
    setErrorField(field)
    if (field && !request.current) {
      form.current?.querySelector<HTMLElement>(`[name="${field}"], [data-clock-field="${field}"]`)?.focus()
    }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current || savingSchedule) return

    setSuggestion(undefined)
    setError('')
    setErrorField(undefined)
    setStale(false)
    const fields = new FormData(event.currentTarget)
    const startDate = String(fields.get('start_date') ?? '')
    const endDate = dateRange ? String(fields.get('end_date') ?? '') : startDate
    const availableFrom = formClock(fields, 'available_from')
    const availableUntil = formClock(fields, 'available_until')
    if (!startDate || !endDate || endDate < startDate) {
      reportError('Tanggal akhir harus sama dengan atau setelah tanggal awal.', startDate && dateRange ? 'end_date' : 'start_date')
      return
    }
    if (!availableFrom || !availableUntil) {
      reportError('Pilih jam dan menit untuk batas awal dan batas akhir pencarian.', availableFrom ? 'available_until' : 'available_from')
      return
    }
    if (availableUntil <= availableFrom) {
      reportError('Jam selesai tersedia harus setelah jam mulai.', 'available_until')
      return
    }
    const window = {
      start_date: startDate, end_date: endDate, available_from: availableFrom, available_until: availableUntil,
      time_zone: zone,
    }

    const controller = new AbortController()
    request.current = controller
    setSearching(true)
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(move ? { current: move.current, window } : window),
        signal: controller.signal, cache: 'no-store',
      })
      if (response.status === 404) {
        setError(move ? 'Sesi tidak ditemukan. Muat ulang sesi.' : 'Tugas tidak ditemukan. Muat ulang daftar tugas.')
        if (move) setStale(true)
        return
      }
      if (response.status === 422 || response.status === 409) {
        const body = await response.json().catch(() => null)
        if (!controller.signal.aborted) setError(typeof body?.detail === 'string' ? body.detail : 'Periksa kembali rentang waktu dan zona.')
        if (move && response.status === 409) setStale(true)
        return
      }
      if (!response.ok) throw new Error('Slot suggestion request failed')
      const result: Suggestion = await response.json()
      if (controller.signal.aborted) return
      if (result.slots.length === 0 && result.message?.startsWith('Rentang yang dipilih sudah berlalu')) {
        const field = endDate < localDate(Date.now(), zone) ? dateRange ? 'end_date' : 'start_date' : 'available_until'
        reportError('Rentang ini sudah lewat. Pilih tanggal atau jam yang masih tersedia.', field)
      } else {
        setSuggestion(result)
      }
    } catch {
      if (!controller.signal.aborted) setError('Gagal mencari waktu. Silakan coba lagi.')
    } finally {
      request.current = null
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  function clearResult() {
    setSuggestion(undefined)
    setError('')
    setErrorField(undefined)
  }

  return (
    <form
      id={id}
      ref={form}
      aria-label="Rentang pencarian waktu"
      aria-busy={searching || savingSchedule}
      className="mx-4 mb-4 rounded-lg border border-indigo-100 bg-indigo-50/60 p-4 sm:mx-6"
      onSubmit={search}
      onChange={event => { if (!(event.target as HTMLElement).closest('[popover]')) clearResult() }}
    >
      <fieldset disabled={searching || savingSchedule} className="min-w-0">
        <legend className="text-sm font-semibold text-slate-900">
          {move ? 'Cari slot pengganti' : multiSession ? `Cari ${requestedSessions} sesi pada hari berbeda` : 'Cari waktu'} · {zoneLabel(zone)}
        </legend>
        <p className="mt-1 text-sm text-slate-600">
          {multiSession ? `${requestedSessions} sesi × ` : 'Durasi '}{formatDuration(duration)}
          {dueAt && <> · Deadline <time dateTime={dueAt}>{formatInstant(Date.parse(dueAt), zone)} {zoneLabel(zone)}</time></>}
        </p>
        {!multiSession && (
          <fieldset className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <legend className="mb-2 font-medium">Hari pencarian</legend>
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="date_mode" value="one" checked={!severalDays} onChange={() => setSeveralDays(false)} />
              Pada satu tanggal
            </label>
            <label className="inline-flex items-center gap-2">
              <input type="radio" name="date_mode" value="many" checked={severalDays} onChange={() => setSeveralDays(true)} />
              Cari beberapa hari
            </label>
          </fieldset>
        )}
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className={`block min-w-0 text-sm font-medium ${dateRange ? '' : 'sm:col-span-2'}`}>
            <span className="block pb-1">{dateRange ? 'Tanggal awal' : 'Tanggal pencarian'}</span>
            <input className={`${inputClass} sm:max-w-64`} name="start_date" type="date" required defaultValue={initialDate} autoFocus
              aria-invalid={errorField === 'start_date'} aria-describedby={errorField === 'start_date' ? `${id}-error` : undefined} />
          </label>
          {dateRange && (
              <label className="block min-w-0 text-sm font-medium">
                <span className="block pb-1">Tanggal akhir</span>
                <input className={`${inputClass} sm:max-w-64`} name="end_date" type="date" required defaultValue={initialDate}
                  aria-invalid={errorField === 'end_date'} aria-describedby={errorField === 'end_date' ? `${id}-error` : undefined} />
              </label>
          )}
          <ClockField name="available_from" label="Tersedia mulai" onCommit={clearResult} errorId={errorField === 'available_from' ? `${id}-error` : undefined} />
          <ClockField name="available_until" label="Tersedia sampai" onCommit={clearResult} errorId={errorField === 'available_until' ? `${id}-error` : undefined} />
        </div>
        {error && <p id={`${id}-error`} role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
        {suggestion?.slots.length === 0 && <p role="status" className="mt-3 text-sm text-slate-700">{suggestion.notice && `${suggestion.notice} `}{suggestion.message}</p>}
        <button type="submit" className={`${primaryButton} mt-4`}>{searching ? 'Mencari…' : 'Cari slot'}</button>
      </fieldset>

      {stale && <button type="button" onClick={move?.onStale} className="mt-2 text-sm font-semibold text-indigo-800 underline">Muat ulang sesi</button>}
      {suggestion && suggestion.slots.length > 0 && (
        <ScheduleResult
          suggestion={suggestion}
          token={token}
          zone={zone}
          move={move}
          editableRange
          onSaved={onSaved}
          onSavingChange={saving => { setSavingSchedule(saving); onSavingChange?.(saving) }}
          onRetry={() => {
            setSuggestion(undefined)
            form.current?.querySelector<HTMLInputElement>('[name="start_date"]')?.focus()
          }}
        />
      )}
    </form>
  )
}
