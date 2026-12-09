import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton } from './personalStyles'
import { ScheduleResult } from './ScheduleResult'
import type { Suggestion } from './ScheduleResult'

type TaskTimeSearchProps = { url: string; token: string; id: string; sessionCount: number }

export function TaskTimeSearch({ url, token, id, sessionCount }: TaskTimeSearchProps) {
  const daily = sessionCount > 1
  const [searching, setSearching] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const form = useRef<HTMLFormElement>(null)
  const [suggestion, setSuggestion] = useState<Suggestion>()
  const [error, setError] = useState('')
  const request = useRef<AbortController>(null)

  useEffect(() => () => request.current?.abort(), [])

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (searching || savingSchedule) return

    setSuggestion(undefined)
    setError('')
    const fields = new FormData(event.currentTarget)
    const headers = { Authorization: `Bearer ${token}` }
    let target = url
    let options: RequestInit = { headers }

    if (daily) {
      const startDate = String(fields.get('start_date'))
      const endDate = String(fields.get('end_date'))
      const availableFrom = String(fields.get('available_from'))
      const availableUntil = String(fields.get('available_until'))
      if (Date.parse(endDate) < Date.parse(startDate) || availableUntil <= availableFrom) {
        setError('Periksa urutan tanggal dan jam tersedia. Jam selesai harus setelah jam mulai pada hari yang sama.')
        return
      }
      options = {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ start_date: startDate, end_date: endDate, available_from: availableFrom, available_until: availableUntil }),
      }
    } else {
      const earliest = `${fields.get('earliest_start')}:00+07:00`
      const latest = `${fields.get('latest_start')}:00+07:00`
      if (!Number.isFinite(Date.parse(earliest)) || !Number.isFinite(Date.parse(latest)) || Date.parse(latest) < Date.parse(earliest)) {
        setError('Masukkan rentang waktu mulai yang valid.')
        return
      }
      const query = new URLSearchParams({ earliest_start: earliest, latest_start: latest })
      target = `${url}?${query}`
    }

    const controller = new AbortController()
    request.current = controller
    setSearching(true)
    try {
      const response = await fetch(target, { ...options, signal: controller.signal, cache: 'no-store' })
      if (response.status === 404) {
        setError('Tugas tidak ditemukan. Muat ulang daftar tugas.')
        return
      }
      if (!response.ok) throw new Error('Slot suggestion request failed')
      const result: Suggestion = await response.json()
      if (!controller.signal.aborted) setSuggestion(result)
    } catch {
      if (!controller.signal.aborted) setError('Gagal mencari waktu. Silakan coba lagi.')
    } finally {
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  return (
    <form
      id={id}
      ref={form}
      aria-label="Rentang pencarian waktu"
      aria-busy={searching || savingSchedule}
      className="mx-4 mb-4 rounded-lg border border-indigo-100 bg-indigo-50/60 p-4 sm:mx-6"
      onSubmit={search}
      onChange={() => {
        setSuggestion(undefined)
        setError('')
      }}
    >
      <fieldset disabled={searching || savingSchedule} className="min-w-0">
        <legend className="text-sm font-semibold text-slate-900">{daily ? `Cari ${sessionCount} sesi pada hari berbeda` : 'Rentang waktu mulai'}</legend>
        <p className="mt-1 text-sm text-slate-600">
          {daily
            ? 'Setiap sesi harus muat di jam tersedia pada hari yang sama.'
            : 'Tugas dapat selesai setelah akhir rentang mulai, selama memenuhi tenggat jika ada.'}
        </p>
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {daily ? (
            <>
              <label className="block min-w-0 text-sm font-medium">
                Tanggal pertama (WIB)
                <input className={inputClass} name="start_date" type="date" required autoFocus />
              </label>
              <label className="block min-w-0 text-sm font-medium">
                Tanggal terakhir (WIB)
                <input className={inputClass} name="end_date" type="date" required />
              </label>
              <label className="block min-w-0 text-sm font-medium">
                Tersedia mulai (WIB)
                <input className={inputClass} name="available_from" type="time" required />
              </label>
              <label className="block min-w-0 text-sm font-medium">
                Tersedia sampai (WIB)
                <input className={inputClass} name="available_until" type="time" required />
              </label>
            </>
          ) : (
            <>
              <label className="block min-w-0 text-sm font-medium">
                Mulai paling awal (WIB)
                <input className={inputClass} name="earliest_start" type="datetime-local" required autoFocus />
              </label>
              <label className="block min-w-0 text-sm font-medium">
                Mulai paling lambat (WIB)
                <input className={inputClass} name="latest_start" type="datetime-local" required />
              </label>
            </>
          )}
        </div>
        <button type="submit" className={`${primaryButton} mt-4`}>{searching ? 'Mencari…' : 'Cari slot'}</button>
      </fieldset>

      {error && <p role="alert" className="mt-3 text-sm text-rose-700">{error}</p>}
      {suggestion && (
        <ScheduleResult
          suggestion={suggestion}
          token={token}
          onSavingChange={setSavingSchedule}
          onRetry={() => {
            setSuggestion(undefined)
            form.current?.querySelector('input')?.focus()
          }}
        />
      )}
    </form>
  )
}
