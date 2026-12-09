import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { ScheduleResult } from './ScheduleResult'
import type { Suggestion } from './ScheduleResult'
import { inputClass, primaryButton } from './personalStyles'

type AssistantReply = {
  suggestion: Suggestion | null
  message: string | null
}

export function PersonalAssistant({ token }: { token: string }) {
  const [reply, setReply] = useState<AssistantReply>()
  const [failed, setFailed] = useState(false)
  const [searching, setSearching] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const request = useRef<AbortController>(null)

  useEffect(() => () => request.current?.abort(), [])

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (searching || savingSchedule) return
    const message = String(new FormData(event.currentTarget).get('message')).trim()
    if (!message) return

    setReply(undefined)
    setFailed(false)
    setSearching(true)
    const controller = new AbortController()
    request.current = controller
    try {
      const response = await fetch('/api/personal-assistant', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
        signal: controller.signal,
        cache: 'no-store',
      })
      if (!response.ok) throw new Error('Assistant request failed')
      const result: AssistantReply = await response.json()
      if (!controller.signal.aborted) setReply(result)
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (!controller.signal.aborted) setSearching(false)
    }
  }

  return (
    <section aria-labelledby="assistant-title" className="max-w-2xl rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h1 id="assistant-title" className="text-2xl font-semibold tracking-tight">Asisten AI Personal</h1>
      <form className="mt-4" onSubmit={ask} aria-busy={searching || savingSchedule}>
        <label className="block text-sm font-medium">
          Permintaan jadwal
          <textarea
            className={inputClass}
            ref={input}
            name="message"
            rows={3}
            maxLength={2000}
            required
            disabled={searching || savingSchedule}
            placeholder="Cari 1 jam buat belanja besok antara jam 4 dan 7 sore"
          />
        </label>
        <button className={`${primaryButton} mt-3`} type="submit" disabled={searching || savingSchedule}>
          {searching ? 'Mencari…' : 'Minta saran'}
        </button>
      </form>
      {failed && (
        <p role="alert" className="mt-4 text-sm text-rose-700">
          Asisten sedang tidak tersedia. Gunakan Cari waktu di{' '}
          <a href="#tugas-personal" className="font-semibold underline">Tugas Personal</a>.
        </p>
      )}
      {reply?.message && (
        <div role="status" className="mt-4 rounded-lg bg-indigo-50 px-4 py-3 text-sm text-indigo-900">
          <p>{reply.message}</p>
          <p className="mt-1">Lengkapi permintaan di atas, lalu kirim lagi.</p>
        </div>
      )}
      {reply?.suggestion && (
        <ScheduleResult
          suggestion={reply.suggestion}
          token={token}
          onSavingChange={setSavingSchedule}
          onRetry={() => {
            setReply(undefined)
            input.current?.focus()
          }}
        />
      )}
    </section>
  )
}
