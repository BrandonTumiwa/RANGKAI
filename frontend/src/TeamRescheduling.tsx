import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import DateTimeField from './DateTimeField'
import { formatInstant, formInstant, zoneLabel } from './personalTime'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'
import { SessionTime } from './ScheduleResult'
import type { TeamTask } from './TeamWorkspace'

type Slot = { starts_at: string; ends_at: string }
type ReportScope = { task_id: string } | Slot
export type Unavailability = { report_id: string; starts_at: string | null; ends_at: string | null; note: string | null }
export type RangeReport = Unavailability & { reporter_id: string; pending_impacts: { task_id: string; proposal_id: string }[] }
export type TeamRequest = <T>(path: string, body: object) => Promise<T>
type Impact = { task_id: string; title: string; approved: Slot | null; pending: Slot | null; already_reported: boolean }
type Preview = { review: string; items: Impact[] }
type Candidate = Slot & { slack_minutes: number }
type IndividualCandidate = Candidate & { joint_compatible: boolean }
type Option = { task_id: string; version: number; candidates: Candidate[]; recommended: Candidate | null; checked_window: Slot | null; longest_minutes: number
  individual_candidates: IndividualCandidate[]; unplaced_reason: 'competes_for_slot' | 'no_available_slot' | null
  alternatives: { member_id: string; slot: Candidate; active_tasks: number; active_minutes: number }[] }
type Plan = { window: Slot; options: Option[]; summary: string | null; ai_unavailable: boolean; summary_available: boolean; search_limited: boolean }

export const needsReschedule = 'Perlu dijadwalkan ulang'
export const rescheduleBadge = 'inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900'

function readWindow(form: HTMLFormElement, zone: string) {
  const fields = new FormData(form)
  const starts_at = formInstant(fields, 'from', zone)
  const ends_at = formInstant(fields, 'until', zone)
  const length = starts_at && ends_at ? Date.parse(ends_at) - Date.parse(starts_at) : 0
  return starts_at && ends_at && length > 0 && length <= 31 * 86_400_000 ? { starts_at, ends_at } : undefined
}

function WindowFields({ zone, showZone = true, onValueChange }: { zone: string; showZone?: boolean; onValueChange?: () => void }) {
  return <div className="grid gap-2 sm:grid-cols-2">
    <DateTimeField name="from" label={showZone ? `Dari (${zoneLabel(zone)})` : 'Dari'} zone={zone} onValueChange={onValueChange} />
    <DateTimeField name="until" label={showZone ? `Sampai (${zoneLabel(zone)})` : 'Sampai'} zone={zone} onValueChange={onValueChange} />
  </div>
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Permintaan gagal. Coba lagi.'
}

function durationText(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  if (hours === 0) return `${minutes} menit`
  return remainder ? `${hours} jam ${remainder} menit` : `${hours} jam`
}

export function UnavailabilityForm({ task, zone, request, busy, saved, primary = false }: {
  task?: TeamTask; zone: string; request: TeamRequest; busy: boolean; saved: () => void; primary?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'task' | 'range'>(task ? 'task' : 'range')
  const [review, setReview] = useState<{ preview: Preview; scope: ReportScope; requestId: string }>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setReview(undefined)
    const scope = mode === 'task' && task ? { task_id: task.id } : readWindow(event.currentTarget, zone)
    if (!scope) { setError('Pilih rentang waktu yang urut dan paling lama 31 hari.'); return }
    setWorking(true)
    try {
      setReview({ preview: await request('/unavailability/preview', scope), scope, requestId: crypto.randomUUID() })
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!review) return
    setError('')
    setWorking(true)
    try {
      await request('/unavailability', { ...review.scope, review: review.preview.review, request_id: review.requestId,
        note: new FormData(event.currentTarget).get('note') })
      saved()
      setOpen(false)
      setReview(undefined)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setWorking(false)
    }
  }

  if (!open) return <button type="button" className={primary ? primaryButton : secondaryButton} disabled={busy} onClick={() => {
    setMode(task ? 'task' : 'range')
    setOpen(true)
  }}>{task ? (task.unavailability ? 'Lihat opsi laporan' : 'Saya berhalangan') : 'Laporkan rentang berhalangan'}</button>

  return <section aria-label="Laporan berhalangan" className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
    <form className="space-y-2" onSubmit={event => void preview(event)}>
      {task && <label className="block font-medium">Cakupan laporan
        <select className={inputClass} value={mode} disabled={working} onChange={event => {
          setMode(event.target.value === 'range' ? 'range' : 'task')
          setReview(undefined)
          setError('')
        }}>
          <option value="task">Sesi tugas ini</option><option value="range">Beberapa sesi dalam rentang waktu</option>
        </select>
        <span className="mt-1 block text-xs font-normal text-slate-600">Opsi kedua memeriksa seluruh sesi yang terkena dampak dalam rentang waktu tersebut.</span>
      </label>}
      {mode === 'task' && task?.slot && <p><strong>{task.title}</strong> · <SessionTime slot={task.slot} zone={zone} /></p>}
      {mode === 'range' && <WindowFields zone={zone} />}
      <div className="flex flex-wrap gap-2">
        <button className={secondaryButton} disabled={working || busy}>{mode === 'range' ? 'Lihat tugas terdampak' : 'Pratinjau dampak'}</button>
        <button type="button" className={secondaryButton} disabled={working} onClick={() => {
          setOpen(false); setReview(undefined); setError('')
        }}>Tutup laporan</button>
      </div>
    </form>
    {review && <form className="space-y-2" onSubmit={event => void submit(event)}>
      {'starts_at' in review.scope && <p>Rentang laporan <SessionTime slot={review.scope} zone={zone} /></p>}
      <ul aria-label="Tugas terdampak" className="space-y-2">
        {review.preview.items.map(item => <li key={item.task_id} className="rounded bg-white p-2">
          <strong>{item.title}</strong>
          {item.approved && <p>Slot disetujui · <SessionTime slot={item.approved} zone={zone} /> {item.already_reported && '· Sudah dilaporkan'}</p>}
          {item.pending && <p>Menunggu persetujuan · <SessionTime slot={item.pending} zone={zone} /></p>}
        </li>)}
      </ul>
      {review.preview.items.some(item => (item.approved && !item.already_reported) || ('starts_at' in review.scope && item.pending)) ? <>
        <p>{'starts_at' in review.scope
          ? 'Ketua akan melihat slot dan usulan yang terdampak. Rentang ini tetap berlaku sampai waktu selesai yang dipilih, meski tugas sudah dipindah atau selesai.'
          : 'Slot disetujui yang baru terdampak akan dilaporkan ke ketua.'}</p>
        <label className="block font-medium">Catatan opsional, hanya untuk Anda dan ketua
          <textarea name="note" rows={2} maxLength={300} className={inputClass} />
        </label>
        <button className={primaryButton} disabled={working || busy}>{working ? 'Mengirim…' : 'Kirim laporan'}</button>
      </> : <p role="status">Tidak ada slot disetujui baru atau usulan pending untuk dilaporkan pada pilihan ini.</p>}
    </form>}
    {error && <p role="alert" className="text-rose-900">{error}</p>}
  </section>
}

export function ReplacementSearch({ report, tasks, zone, request, busy, nameOf, openTask, onPropose, shared = false }: {
  report: Unavailability; tasks: TeamTask[]; zone: string; request: TeamRequest
  busy: boolean; nameOf: (id: string) => string; openTask?: (id: string) => void
  onPropose?: (task: TeamTask, slot: Slot, version: number, reportError: (message: string) => void) => Promise<boolean>
  shared?: boolean
}) {
  const [plan, setPlan] = useState<Plan>()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const [summarizing, setSummarizing] = useState(false)
  const [summaryError, setSummaryError] = useState('')
  const locked = useRef(false)
  const availableTasks = tasks.filter(task => !task.cancelled_at && task.slot && task.duration_minutes !== null
    && task.work_status !== 'done' && !task.proposals.some(proposal => proposal.status === 'pending'))
  const multiple = availableTasks.length > 1

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || busy || summarizing) return
    setError('')
    setSummaryError('')
    const window = readWindow(event.currentTarget, zone)
    if (!window) { setError('Pilih rentang waktu yang urut dan paling lama 31 hari.'); return }
    locked.current = true
    setWorking(true)
    setPlan(undefined)
    try {
      setPlan(await request(`/unavailability/${report.report_id}/options`, window))
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      locked.current = false
      setWorking(false)
    }
  }

  async function summarize(source: Plan) {
    setSummaryError('')
    setSummarizing(true)
    try {
      const result = await request<Plan>(`/unavailability/${report.report_id}/options`, { ...source.window, summarize: true })
      setPlan(current => current === source
        ? result.ai_unavailable ? { ...source, ai_unavailable: true, summary: null } : result
        : current)
    } catch (error) {
      setSummaryError(errorMessage(error))
    } finally {
      setSummarizing(false)
    }
  }

  async function propose(task: TeamTask, option: Option, slot: Candidate) {
    if (!onPropose || locked.current || busy) return
    setError('')
    locked.current = true
    setWorking(true)
    try {
      await onPropose(task, slot, option.version, setError)
    } finally {
      locked.current = false
      setWorking(false)
    }
  }

  if (!availableTasks.length) return null

  return <details data-shared-plan={shared ? '' : undefined} data-task-replacement={onPropose && !shared ? '' : undefined}
    className="mt-2 rounded-lg border border-slate-200 bg-white p-3 text-sm">
    <summary className={shared ? 'cursor-pointer rounded font-semibold text-indigo-800 underline focus-visible:outline-2 focus-visible:outline-indigo-600'
      : `${primaryButton} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
      {shared ? 'Lihat rencana bersama' : onPropose ? 'Cari waktu pengganti' : 'Periksa opsi penjadwalan'}
    </summary>
    <ul className="mt-3 space-y-2">
      {availableTasks.map(task => task.duration_minutes !== null && <li key={task.id}>
        <p className="font-semibold wrap-anywhere">{task.title}</p>
        <p className="text-slate-700">{durationText(task.duration_minutes)} · Deadline {formatInstant(Date.parse(task.due_at), zone)} {zoneLabel(zone)}</p>
      </li>)}
    </ul>
    <form className="mt-3 space-y-2" onSubmit={event => void search(event)}>
      <fieldset disabled={working || busy || summarizing}>
        <legend className="mb-1 font-medium">Rentang pencarian jadwal baru ({zoneLabel(zone)})</legend>
        <p className="mb-2 text-xs text-slate-600">Jam ini menentukan kapan Anda bisa dijadwalkan ulang.</p>
        <WindowFields zone={zone} showZone={false} onValueChange={() => { setPlan(undefined); setError(''); setSummaryError('') }} />
      </fieldset>
      <button className={primaryButton} disabled={working || busy || summarizing}>{working && !plan ? 'Mencari…' : 'Periksa waktu tersedia'}</button>
    </form>
    {plan && <div className="mt-3 space-y-2">
      {plan.search_limited && <p className="text-slate-700">Pencarian urutan bersama dibatasi untuk laporan ini. Beberapa penempatan alternatif mungkin belum diperiksa.</p>}
      {multiple && plan.summary_available && <button type="button" className={secondaryButton} disabled={summarizing || working || busy}
        onClick={() => void summarize(plan)}>{summarizing ? 'Menyiapkan penjelasan…' : 'Jelaskan rekomendasi'}</button>}
      {multiple && plan.summary && <p role="status">{plan.summary}</p>}
      {multiple && plan.ai_unavailable && <p role="status">Penjelasan Groq gagal dimuat. Opsi jadwal tetap bisa dipakai.</p>}
      {summaryError && <p role="alert">Penjelasan gagal dimuat. {summaryError}</p>}
      <ol className="space-y-2">
        {plan.options.map(option => {
          const task = availableTasks.find(item => item.id === option.task_id)
          if (!task || task.duration_minutes === null) return null
          const individualOnly = option.individual_candidates.filter(slot => !slot.joint_compatible)
          return <li key={task.id} className="space-y-2 rounded-lg bg-slate-50 p-3">
            {multiple && <p className="font-semibold wrap-anywhere">{task.title}</p>}
            {option.candidates.length > 0 ? <>
              <p className="font-medium">Slot yang muat bersama ({zoneLabel(zone)})</p>
              <ul className="space-y-2">
                {option.candidates.map(slot => <li key={slot.starts_at} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 bg-white p-2">
                  <span><SessionTime slot={slot} zone={zone} showZone={false} />
                    {slot.starts_at === option.recommended?.starts_at && <span className="ml-2 text-xs font-semibold text-indigo-900">Direkomendasikan</span>}
                  </span>
                  {onPropose && <button type="button" className={secondaryButton} disabled={working || busy}
                    onClick={() => void propose(task, option, slot)}>{working ? 'Mengirim…' : 'Usulkan slot ini'}</button>}
                </li>)}
              </ul>
            </> : <>
              <p role="status">{option.unplaced_reason === 'competes_for_slot'
                ? 'Slot yang muat untuk sesi ini bertabrakan dengan sesi yang dipilih dalam rencana bersama.'
                : option.checked_window ? `Belum ada slot ${task.duration_minutes} menit sebelum deadline dalam rentang ini.`
                : 'Rentang pilihan tidak memiliki waktu mendatang sebelum deadline.'}</p>
              {option.alternatives.length > 0 && <>
                <p className="font-medium">Opsi untuk anggota lain ({zoneLabel(zone)})</p>
                <ul>{option.alternatives.map(other => <li key={other.member_id}>{nameOf(other.member_id)} · <SessionTime slot={other.slot} zone={zone} showZone={false} /> · {other.active_tasks} tugas aktif</li>)}</ul>
              </>}
            </>}
            {individualOnly.length > 0 && <details>
              <summary className="cursor-pointer rounded font-medium text-slate-700 focus-visible:outline-2 focus-visible:outline-indigo-600">
                Slot yang hanya muat jika sesi dicari sendiri ({zoneLabel(zone)})
              </summary>
              <ul className="mt-1 space-y-1">
                {individualOnly.map(slot => <li key={slot.starts_at}><SessionTime slot={slot} zone={zone} showZone={false} /></li>)}
              </ul>
            </details>}
            {openTask && <button type="button" className={secondaryButton} onClick={() => openTask(task.id)}>Buka tugas {task.title}</button>}
          </li>
        })}
      </ol>
    </div>}
    {error && <p role="alert" className="mt-2 text-rose-900">{error}</p>}
  </details>
}
