import { useEffect, useRef, useState } from 'react'
import type { FormEvent, RefObject } from 'react'
import { ScheduleResult } from './ScheduleResult'
import { AssistantDraftEditor, manualDraft } from './AssistantDraft'
import type { DayDraft } from './AssistantDraft'
import { inputClass, primaryButton, priorities, secondaryButton } from './personalStyles'
import type { Priority } from './personalStyles'
import { calendarLink, dateStamp, formatClock, formatInstant, localDate, zoneLabel } from './personalTime'

type DailyPlan = {
  date: string
  time_zone: string
  scheduled: {
    title: string
    kind: 'fixed' | 'required' | 'task' | 'optional'
    is_saved: boolean
    starts_at: string
    ends_at: string
    deadline: string | null
    priority: Priority | null
    task_id?: string | null
    can_save?: boolean
    has_time_constraint?: boolean
  }[]
  deferred: { title: string; reason: string; deadline: string | null; overdue: boolean; duration_unknown?: boolean; priority?: Priority | null }[]
  assumptions: string[]
  decision: string | null
  recommendation: { title: string; reason: string } | null
  next_step: string | null
}

const planDate = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'long' })

function PlanPriority({ priority }: { priority: Priority }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${priorities[priority].badge}`}>
    <span className="sr-only">Prioritas </span>{priorities[priority].label}
  </span>
}

function DailyPlanResult({ plan, zone, details, token, onEdit, saving, onSavingChange }: {
  plan: DailyPlan
  zone: string
  details: RefObject<HTMLElement | null>
  token: string
  onEdit: () => void
  saving: boolean
  onSavingChange: (saving: boolean) => void
}) {
  const [confirmation, setConfirmation] = useState<string>()
  const [saved, setSaved] = useState<Record<string, string>>({})
  const proposed = plan.scheduled.filter(item => !item.is_saved && !(item.task_id && saved[item.task_id]))
  const savedItems = plan.scheduled.filter(item => item.is_saved || Boolean(item.task_id && saved[item.task_id]))
  const displayTime = (stamp: string) => localDate(Date.parse(stamp), zone) === plan.date
    ? formatClock(Date.parse(stamp), zone) : formatInstant(Date.parse(stamp), zone)

  return (
    <section ref={details} tabIndex={-1} className="mt-5 scroll-mt-4 rounded-2xl border border-violet-200 bg-slate-50/80 p-3.5 sm:p-4" aria-label="Rencana harian">
      <div className="flex flex-wrap items-start justify-between gap-2.5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-slate-950">Usulan rencana harian · {planDate.format(dateStamp(plan.date))}</h2>
          <p className="mt-0.5 text-xs text-slate-600">
            {savedItems.length} tersimpan · {proposed.length} usulan belum tersimpan
            {plan.deferred.length > 0 && ` · ${plan.deferred.length} belum muat`}
          </p>
        </div>
        <button type="button" className={`${secondaryButton} px-3 py-1.5 text-xs`} onClick={onEdit} disabled={saving}>Ubah rencana</button>
      </div>

      {plan.recommendation && (
        <div className="mt-3 rounded-xl border border-violet-200 bg-violet-50 px-3.5 py-2.5 text-sm text-violet-950">
          <p className="text-xs font-semibold tracking-wide text-violet-800 uppercase">Mulai lebih dulu</p>
          <p className="mt-0.5 font-semibold wrap-anywhere">{plan.recommendation.title}</p>
          <p className="mt-0.5 text-xs text-violet-900 sm:text-sm">{plan.recommendation.reason}</p>
        </div>
      )}

      {plan.time_zone !== zone && <p className="mt-2 text-xs text-slate-600">Hari rencana di {zoneLabel(plan.time_zone)} · Jam ditampilkan di {zoneLabel(zone)}</p>}
      {plan.assumptions.map(assumption => <p key={assumption} className="mt-2 text-xs text-slate-600">{assumption}</p>)}

      {plan.scheduled.length === 0 ? (
        <p className="mt-3 rounded-xl border border-dashed border-slate-200 bg-white p-3.5 text-sm text-slate-600">
          Belum ada blok terjadwal atau usulan slot yang muat pada jam senggang ini.
        </p>
      ) : (
        <ol className="mt-3 space-y-2.5" aria-label="Urutan jadwal dan usulan">
          {plan.scheduled.map(item => {
            const isSaved = item.is_saved || Boolean(item.task_id && saved[item.task_id])
            const confirming = !item.is_saved && item.task_id && item.can_save && confirmation === item.task_id
            return (
              <li
                key={`${item.starts_at}-${item.title}`}
                className={`rounded-xl border p-3 text-sm ${isSaved
                  ? 'border-slate-200 bg-slate-100/80'
                  : 'border-dashed border-violet-300 bg-violet-50/40 shadow-xs'}`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold tabular-nums text-slate-700">
                    {displayTime(item.starts_at)}–{displayTime(item.ends_at)} {zoneLabel(zone)}
                  </span>
                  <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${isSaved
                    ? 'bg-slate-200 text-slate-800'
                    : 'bg-violet-100 text-violet-900'}`}>
                    <span aria-hidden="true">{isSaved ? '✓' : '✦'}</span>
                    {isSaved ? (item.kind === 'task' ? 'Sesi tersimpan' : 'Agenda tersimpan') : 'Usulan · Belum tersimpan'}
                  </span>
                </div>

                <p className="mt-1.5 font-semibold wrap-anywhere text-slate-950">{item.title}</p>

                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                  <span>
                    {isSaved ? (item.kind === 'task' ? 'Tugas terjadwal' : 'Agenda tetap di kalender')
                      : item.kind === 'fixed' ? 'Agenda tetap'
                      : item.kind === 'required' ? 'Kebutuhan wajib'
                      : item.deadline ? 'Dengan deadline'
                      : item.has_time_constraint ? 'Ada batas waktu' : 'Fleksibel'}
                  </span>
                  {item.priority && <PlanPriority priority={item.priority} />}
                  {item.deadline && (
                    <span>· Deadline <time dateTime={item.deadline}>{formatInstant(Date.parse(item.deadline), zone)} {zoneLabel(zone)}</time></span>
                  )}
                </div>

                <div className="mt-2.5 flex flex-wrap items-center gap-2">
                  {item.task_id && saved[item.task_id] && confirmation !== item.task_id ? (
                    <a href={calendarLink(saved[item.task_id], zone)} className="inline-flex items-center rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-slate-50">
                      Lihat di Kalender
                    </a>
                  ) : !item.is_saved && item.task_id && item.can_save && confirmation !== item.task_id ? (
                    <button type="button" disabled={saving} className={`${primaryButton} px-3 py-1.5 text-xs`}
                      onClick={() => setConfirmation(item.task_id ?? undefined)}>Simpan ke Kalender</button>
                  ) : !item.is_saved && item.task_id && !item.can_save ? (
                    <a href={`#tugas-personal?task=${item.task_id}&aksi=cari`} className="inline-flex items-center rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100">
                      Cari waktu di Tugas Personal
                    </a>
                  ) : !item.is_saved && !item.task_id && (
                    <div className="space-y-1">
                      <a
                        href={item.kind === 'fixed' ? calendarLink(item.starts_at, zone) : `#tugas-personal?${new URLSearchParams({
                          baru: '1', judul: item.title, menit: String((Date.parse(item.ends_at) - Date.parse(item.starts_at)) / 60000),
                          prioritas: item.priority ?? 'medium',
                          mulai: item.starts_at, selesai: item.ends_at,
                        })}`}
                        className="inline-flex items-center rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-100"
                      >
                        {item.kind === 'fixed' ? 'Tambah agenda dari Kalender' : 'Buat tugas'}
                      </a>
                      {item.kind !== 'fixed' && (
                        <p className="text-xs text-slate-600">Setelah tugas dibuat, kamu bisa mengonfirmasi slot ini.</p>
                      )}
                    </div>
                  )}
                </div>

                {confirming && (
                  <div className="mt-3 rounded-lg border border-violet-200 bg-violet-50/60 p-3">
                    <ScheduleResult
                      suggestion={{ task: { id: item.task_id!, title: item.title }, slots: [item], requested_sessions: 1,
                        missing_sessions: 0, time_zone: plan.time_zone, message: null }}
                      token={token} zone={zone} onRetry={onEdit} onSavingChange={onSavingChange}
                      onSaved={result => {
                        const id = item.task_id
                        if (id) setSaved(current => ({ ...current, [id]: result.starts_at }))
                      }}
                      saveLabel="Konfirmasi simpan"
                    />
                    {!saved[item.task_id!] && <button type="button" disabled={saving} className={`${secondaryButton} mt-2 px-3 py-1.5 text-xs`}
                      onClick={() => setConfirmation(undefined)}>Kembali ke hasil</button>}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      )}

      {plan.decision && plan.decision !== plan.recommendation?.reason && (
        <p className="mt-3 text-sm text-indigo-900">{plan.decision}</p>
      )}

      {plan.deferred.length > 0 && (
        <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-sm text-amber-950">
          <div className="flex items-center gap-2">
            <span aria-hidden="true" className="text-sm font-bold">!</span>
            <h3 className="font-semibold">Belum muat · Perlu ditunda atau disesuaikan</h3>
          </div>
          <ul className="mt-2 space-y-2">
            {plan.deferred.map((item, index) => (
              <li key={`${item.title}-${index}`} className="rounded-lg border border-amber-200/80 bg-white/80 p-2.5 text-xs sm:text-sm">
                <div className="flex flex-wrap items-center gap-1.5">
                  <strong className="wrap-anywhere text-slate-950">{item.title}</strong>
                  {item.priority && <PlanPriority priority={item.priority} />}
                  {item.duration_unknown
                    ? <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-950">Durasi belum diketahui</span>
                    : item.overdue
                    ? <span className="inline-block rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">Lewat deadline</span>
                    : null}
                </div>
                {(!item.overdue || item.duration_unknown) && (
                  <p className="mt-1 text-xs text-slate-700">{item.reason}</p>
                )}
                {item.deadline && (
                  <p className="mt-1 text-xs text-slate-600">
                    Deadline <time dateTime={item.deadline}>{formatInstant(Date.parse(item.deadline), zone)} {zoneLabel(zone)}</time>
                  </p>
                )}
              </li>
            ))}
          </ul>
          {plan.next_step && <p className="mt-2.5 text-xs font-medium">{plan.next_step}</p>}
        </div>
      )}
    </section>
  )
}

type AssistantReply = {
  daily_plan: DailyPlan | null
  draft: DayDraft | null
  message: string | null
}

class AssistantRequestError extends Error {}

async function readReply(response: Response): Promise<AssistantReply> {
  if (response.ok) return response.json()
  const body = await response.json().catch(() => null)
  const detail = body?.detail
  const message = typeof detail === 'string' ? detail : detail?.message
  throw new AssistantRequestError(typeof message === 'string' ? message : 'Permintaan belum berhasil. Coba lagi.')
}

type ChatMessage = { sender: 'user' | 'assistant'; text: string; changes?: string[] }

function summarizeChanges(previous: DailyPlan | undefined, current: DailyPlan, zone: string) {
  if (!previous) return []
  function indexPlan(plan: DailyPlan) {
    const counts = new Map<string, number>()
    return new Map(plan.scheduled.filter(item => !item.is_saved).map(item => {
      const name = `${item.kind}-${item.title}`
      const count = (counts.get(name) ?? 0) + 1
      counts.set(name, count)
      return [`${name}-${count}`, item] as const
    }))
  }
  const old = indexPlan(previous)
  const next = indexPlan(current)
  const changes: string[] = []
  for (const [key, item] of old) {
    const newer = next.get(key)
    if (!newer) {
      changes.push(`${item.title} tidak lagi masuk usulan jadwal.`)
    } else if (Date.parse(newer.starts_at) !== Date.parse(item.starts_at) || Date.parse(newer.ends_at) !== Date.parse(item.ends_at)) {
      const oldWindow = `${formatClock(Date.parse(item.starts_at), zone)}–${formatClock(Date.parse(item.ends_at), zone)}`
      const newWindow = `${formatClock(Date.parse(newer.starts_at), zone)}–${formatClock(Date.parse(newer.ends_at), zone)}`
      changes.push(`${item.title} bergeser dalam usulan dari ${oldWindow} ke ${newWindow} ${zoneLabel(zone)}.`)
    }
  }
  for (const [key, item] of next) {
    if (!old.has(key)) changes.push(`${item.title} masuk usulan jadwal.`)
  }
  return changes
}

export function PersonalAssistant({ token, zone, embedded = false }: { token: string; zone: string; embedded?: boolean }) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [draft, setDraft] = useState<DayDraft>()
  const [lastPlan, setLastPlan] = useState<DailyPlan>()
  const history = useRef<HTMLOListElement>(null)
  const details = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [planError, setPlanError] = useState<string>()
  const [text, setText] = useState('')
  const [failed, setFailed] = useState(false)
  const [searching, setSearching] = useState(false)
  const [planning, setPlanning] = useState(false)
  const [savingSchedule, setSavingSchedule] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const request = useRef<AbortController>(null)
  const busy = searching || planning || savingSchedule
  const visiblePlan = !editorOpen && !searching ? lastPlan : undefined

  useEffect(() => () => request.current?.abort(), [])
  useEffect(() => {
    if (history.current) history.current.scrollTop = history.current.scrollHeight
  }, [messages, embedded])
  useEffect(() => {
    if (editorOpen) heading.current?.focus()
  }, [editorOpen])

  function resetChat() {
    request.current?.abort()
    request.current = null
    setMessages([])
    setDraft(undefined)
    setLastPlan(undefined)
    setEditorOpen(false)
    setPlanError(undefined)
    setText('')
    setFailed(false)
    setSearching(false)
    setPlanning(false)
    input.current?.focus()
  }

  function openEditor() {
    setDraft(current => current ?? manualDraft(zone))
    setPlanError(undefined)
    if (editorOpen) heading.current?.focus()
    else setEditorOpen(true)
  }

  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (request.current || savingSchedule) return
    const message = text.trim()
    if (!message) return

    const controller = new AbortController()
    request.current = controller
    setMessages(current => [...current, { sender: 'user', text: message }])
    setText('')
    setFailed(false)
    setSearching(true)
    try {
      const response = await fetch('/api/personal-assistant', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ message, draft, time_zone: zone, draft_only: true }),
        signal: controller.signal,
        cache: 'no-store',
      })
      const result = await readReply(response)
      if (controller.signal.aborted) return

      const nextDraft = draft || result.draft?.activities.length ? result.draft ?? draft : undefined
      if (nextDraft) {
        setDraft(nextDraft)
        setPlanError(undefined)
        setEditorOpen(true)
      }
      const answer = result.message ?? (nextDraft
        ? 'Periksa dan lengkapi draf, lalu pilih Susun rencana.'
        : 'Kegiatan apa yang ingin kamu jadwalkan? Contohnya, “Besok aku mau belajar 1 jam dari jam 14:00.”')
      setMessages(current => [...current, { sender: 'assistant', text: answer }])
    } catch (error) {
      if (!controller.signal.aborted) {
        setFailed(true)
        setText(message)
        const reason = error instanceof AssistantRequestError ? error.message : 'Asisten sedang tidak tersedia.'
        setMessages(current => [...current, { sender: 'assistant', text: reason }])
      }
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setSearching(false)
      }
    }
  }

  async function calculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || request.current || savingSchedule) return
    if (!draft.available_from || !draft.available_until) {
      setPlanError('Isi jam mulai dan selesai senggang.')
      event.currentTarget.querySelector<HTMLButtonElement>(`[data-clock-field="draft_${draft.available_from ? 'until' : 'from'}"]`)?.focus()
      return
    }
    const missingDuration = draft.activities.findIndex(item => item.kind !== 'fixed' &&
      !draft.postponed?.some(entry => entry.title === item.title) && (item.duration_minutes ?? 0) <= 0)
    if (missingDuration !== -1) {
      setPlanError(`Isi durasi lebih dari nol untuk ${draft.activities[missingDuration].title || `kegiatan ${missingDuration + 1}`}.`)
      event.currentTarget.querySelector<HTMLInputElement>(`[aria-label="Jam kegiatan ${missingDuration + 1}"]`)?.focus()
      return
    }
    const controller = new AbortController()
    request.current = controller
    setPlanError(undefined)
    setPlanning(true)
    try {
      const response = await fetch('/api/personal-assistant/plan', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
        signal: controller.signal,
        cache: 'no-store',
      })
      const result = await readReply(response)
      if (controller.signal.aborted) return
      if (result.draft) setDraft(result.draft)
      if (result.daily_plan) {
        const changes = summarizeChanges(lastPlan, result.daily_plan, result.daily_plan.time_zone)
        setLastPlan(result.daily_plan)
        setEditorOpen(false)
        if (failed) setText('')
        setFailed(false)
        setMessages(current => [...current, { sender: 'assistant', text: 'Rencana dihitung dari draf.',
          changes }])
        requestAnimationFrame(() => details.current?.focus())
      } else {
        setPlanError(result.message ?? 'Periksa isian draf, lalu susun kembali.')
      }
    } catch (error) {
      if (!controller.signal.aborted) setPlanError(error instanceof AssistantRequestError
        ? error.message : 'Rencana belum bisa dihitung. Coba lagi.')
    } finally {
      if (!controller.signal.aborted) {
        request.current = null
        setPlanning(false)
      }
    }
  }

  const Heading = embedded ? 'h2' : 'h1'
  const draftVisible = Boolean(editorOpen && draft)
  return (
    <section aria-labelledby="assistant-title" className={`@container min-w-0 overflow-hidden rounded-2xl border border-violet-200 bg-white shadow-sm ${embedded ? '' : 'max-w-3xl'}`}>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-violet-200 bg-violet-50/70 px-5 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-xl bg-violet-600 text-white shadow-xs">
            <svg viewBox="0 0 20 20" fill="none" className="size-5">
              <path d="M10 2.5 11.8 7l4.7 1.8-4.7 1.8L10 15.2l-1.8-4.6L3.5 8.8 8.2 7 10 2.5Z" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
            </svg>
          </span>
          <Heading id="assistant-title" className="min-w-0 text-lg font-semibold tracking-tight text-slate-950 sm:text-xl">Asisten AI Personal</Heading>
        </div>
        {(messages.length > 0 || text || draft) && (
          <button type="button" onClick={resetChat} disabled={savingSchedule} className={`${secondaryButton} px-3 py-1.5 text-xs`}>
            Mulai chat baru
          </button>
        )}
      </div>

      <div className="p-5 sm:p-6">
        {messages.length > 0 && (
          <ol ref={history} aria-label="Riwayat chat" role="log" tabIndex={0} className="max-h-72 space-y-3 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50 p-3">
            {messages.map((message, index) => (
              <li
                key={index}
                className={message.sender === 'user'
                  ? 'ml-6 rounded-2xl rounded-tr-sm bg-violet-600 px-3.5 py-2.5 text-sm text-white shadow-xs'
                  : 'mr-4 rounded-2xl rounded-tl-sm border border-slate-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 shadow-xs'}
              >
                <p className={`text-xs font-semibold ${message.sender === 'user' ? 'text-violet-100' : 'text-violet-800'}`}>
                  {message.sender === 'user' ? 'Anda' : 'Asisten'}
                </p>
                <p className="mt-1 whitespace-pre-wrap break-words leading-relaxed">{message.text}</p>
                {message.changes && message.changes.length > 0 && (
                  <ul className="mt-2 list-disc space-y-1 rounded-lg bg-slate-50 px-3 py-2 pl-6 text-xs text-slate-700">
                    {message.changes.map((change, position) => <li key={position}>{change}</li>)}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        )}

        {draftVisible && draft && (
          <AssistantDraftEditor draft={draft} heading={heading} disabled={busy} planning={planning}
            error={planError} onSubmit={calculate} onChange={next => { setDraft(next); setPlanError(undefined) }} />
        )}

        <form className={draftVisible ? 'mt-4 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5' : messages.length > 0 ? 'mt-4' : ''} onSubmit={ask} aria-busy={searching}>
          <label className="block text-sm font-semibold text-slate-900">
            {draftVisible ? 'Lanjutkan chat (opsional)' : messages.length ? 'Pesan berikutnya' : 'Permintaan jadwal'}
            <textarea
              className={inputClass}
              ref={input}
              name="message"
              rows={draftVisible ? 2 : 3}
              maxLength={2000}
              value={text}
              onChange={event => setText(event.target.value)}
              required
              disabled={busy}
              placeholder={messages.length ? 'Jawab atau koreksi rencana' : 'Hari ini enaknya ngapain dulu?'}
            />
          </label>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <button className={draftVisible ? secondaryButton : primaryButton} type="submit" disabled={busy}>
              {searching ? 'Membaca permintaan…' : failed ? 'Coba lagi' : 'Kirim'}
            </button>
            {failed && <button type="button" className={secondaryButton}
              onClick={openEditor} disabled={busy}>Lanjutkan lewat formulir</button>}
            {visiblePlan && (
              <button
                type="button"
                className="ml-auto text-xs font-semibold text-indigo-800 underline underline-offset-4"
                onClick={() => { details.current?.focus({ preventScroll: true }); details.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }) }}
              >
                Lihat rincian rencana
              </button>
            )}
          </div>
        </form>

        {visiblePlan && <DailyPlanResult plan={visiblePlan} zone={zone} details={details}
          token={token} saving={savingSchedule} onSavingChange={setSavingSchedule} onEdit={openEditor} />}
      </div>
    </section>
  )
}
