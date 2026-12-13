import { lazy, Suspense, useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton, priorities, secondaryButton } from './personalStyles'
import { TaskTimeSearch } from './TaskTimeSearch'
import { DeletePersonalTaskDialog, PersonalTaskDeleteMenu } from './PersonalTaskDeletion'
import { calendarLink, formatClock, formatDuration, formatInstant, formInstant, localDate, zoneLabel } from './personalTime'
import { ScheduleResult, SessionTime } from './ScheduleResult'
import type { ChangedSchedule, Slot } from './ScheduleResult'
import type { Priority } from './personalStyles'

export type Task = {
  id: string
  title: string
  duration_minutes: number
  due_at: string | null
  session_count: number
  priority: Priority
  scheduled_sessions?: number
  first_scheduled_at?: string | null
  completed?: boolean
}

export type TaskPrefill = { title: string; duration: number; priority: Priority; slot?: Slot }

type TaskPanel = { taskId: string; kind: 'search' | 'schedule' } | { taskId: string; kind: 'proposal'; slot: Slot }

const tasksUrl = '/api/personal-tasks'
const maxDuration = 2_147_483_647
const PersonalSchedule = lazy(() => import('./PersonalSchedule'))
const DateTimeField = lazy(() => import('./DateTimeField'))
const taskColumns = 'md:grid-cols-[minmax(0,1.6fr)_6.5rem_minmax(0,1.1fr)_5.5rem_10.5rem] md:gap-x-3 md:px-6'
function deadlineOrder(dueAt: string | null) {
  return dueAt === null ? Infinity : Date.parse(dueAt)
}

export function isTaskOverdue(task: Task, now: number) {
  return !task.completed && deadlineOrder(task.due_at) <= now
}

export function OverdueTaskBadge() {
  return <span className="inline-block rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-900">Lewat deadline</span>
}

function TaskForm({
  token,
  zone,
  onCancel,
  onSaved,
  prefill,
  task,
  onManageSchedule,
}: {
  token: string
  zone: string
  onCancel: () => void
  onSaved: (task: Task) => void
  prefill?: TaskPrefill
  task?: Task
  onManageSchedule: () => void
}) {
  const [saving, setSaving] = useState(false)
  const [severalDays, setSeveralDays] = useState((task?.session_count ?? 1) > 1)
  const [error, setError] = useState('')
  const [scheduleChanged, setScheduleChanged] = useState(false)
  const pending = useRef(false)
  const duration = task?.duration_minutes ?? prefill?.duration ?? 0
  const deadlineInstant = task?.due_at ? Date.parse(task.due_at) : null
  const initialDeadline = deadlineInstant === null ? ''
    : `${localDate(deadlineInstant, zone)}T${formatClock(deadlineInstant, zone)}`

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current || scheduleChanged) return

    const fields = new FormData(event.currentTarget)
    const title = String(fields.get('title')).trim()
    const hours = Number(fields.get('hours'))
    const minutes = Number(fields.get('minutes'))
    const durationMinutes = hours * 60 + minutes
    const sessionCount = severalDays ? Number(fields.get('session_count')) : 1
    const hasDeadline = Boolean(fields.get('due_at'))
    // Preserve the original instant if its displayed deadline was left as-is.
    const deadlineUnchanged = !fields.has('due_at') || fields.get('due_at') === initialDeadline
    const dueAt = task && deadlineUnchanged ? task.due_at : formInstant(fields, 'due_at', zone)

    if (!title || Array.from(title).length > 200) {
      setError('Judul harus berisi 1–200 karakter.')
      return
    }
    if (!Number.isInteger(hours) || hours < 0 || !Number.isInteger(minutes) || minutes < 0 || minutes > 59 || durationMinutes < 1 || durationMinutes > maxDuration) {
      setError('Masukkan durasi dalam menit sebagai bilangan bulat positif.')
      return
    }
    if (severalDays && (!Number.isInteger(sessionCount) || sessionCount < 2 || sessionCount > maxDuration)) {
      setError('Masukkan jumlah hari dalam bentuk bilangan bulat, minimal 2.')
      return
    }
    if (hasDeadline && dueAt === null) {
      setError('Isi tanggal dan jam deadline (HH:mm) yang valid di zona aktif, atau kosongkan keduanya.')
      return
    }

    setError('')
    pending.current = true
    setSaving(true)
    try {
      const response = await fetch(task ? `${tasksUrl}/${task.id}` : tasksUrl, {
        method: task ? 'PATCH' : 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          duration_minutes: durationMinutes,
          session_count: sessionCount,
          due_at: dueAt,
          priority: fields.get('priority'),
        }),
      })
      if (!response.ok) {
        if (task && response.status === 409) {
          const failure = await response.json().catch(() => null)
          if (failure?.detail?.code === 'task_already_scheduled') {
            setError(failure.detail.message)
            setScheduleChanged(true)
            return
          }
        }
        throw new Error('Task write failed')
      }
      onSaved(await response.json())
    } catch {
      setError('Tugas gagal disimpan. Silakan coba lagi.')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <section id={task ? 'form-edit-tugas' : 'form-tambah-tugas'} aria-labelledby="form-heading" className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 xl:order-2">
      <h2 id="form-heading" className="text-base font-semibold">{task ? 'Edit tugas' : 'Tambah tugas'}</h2>
      {prefill?.slot && <p className="mt-2 text-sm text-slate-600">Usulan dari Asisten · <SessionTime slot={prefill.slot} zone={zone} /></p>}
      <form className="mt-5 space-y-4" onSubmit={save} aria-busy={saving}>
        <label className="block text-sm font-medium">
          Judul
          <input name="title" required autoFocus maxLength={200} defaultValue={task?.title ?? prefill?.title} className={inputClass} />
        </label>
        <label className="block text-sm font-medium">
          Pengerjaan
          <select className={inputClass} value={severalDays ? 'daily' : 'single'} onChange={event => setSeveralDays(event.target.value === 'daily')}>
            <option value="single">Satu sesi</option>
            <option value="daily">Beberapa hari</option>
          </select>
        </label>
        {severalDays && (
          <label className="block text-sm font-medium">
            Jumlah hari
            <input name="session_count" type="number" min={2} max={maxDuration} step={1} required
              defaultValue={task && task.session_count > 1 ? task.session_count : undefined} className={inputClass} />
          </label>
        )}
        <fieldset>
          <legend className="text-sm font-medium">{severalDays ? 'Durasi per hari' : 'Estimasi durasi'}</legend>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm text-slate-700">
              Jam
              <input name="hours" type="number" min={0} max={Math.floor(maxDuration / 60)} step={1} defaultValue={Math.floor(duration / 60)} required className={inputClass} />
            </label>
            <label className="block text-sm text-slate-700">
              Menit
              <input name="minutes" type="number" min={0} max={59} step={1} defaultValue={duration % 60} required className={inputClass} />
            </label>
          </div>
        </fieldset>
        <Suspense fallback={<p role="status" className="text-sm text-slate-600">Memuat pemilih deadline…</p>}>
          <DateTimeField name="due_at" label={`Deadline (opsional, ${zoneLabel(zone)})`} zone={zone} initialValue={initialDeadline} />
        </Suspense>
        <label className="block text-sm font-medium">
          Prioritas
          <select name="priority" defaultValue={task?.priority ?? prefill?.priority ?? 'medium'} className={inputClass}>
            {Object.entries(priorities).map(([value, info]) => <option key={value} value={value}>{info.label}</option>)}
          </select>
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" onClick={onCancel} disabled={saving} className={secondaryButton}>Batal</button>
          {scheduleChanged ? <button type="button" onClick={onManageSchedule} className={primaryButton}>Kelola jadwal</button> :
            <button type="submit" disabled={saving} className={primaryButton}>
              {saving ? 'Menyimpan…' : task ? 'Simpan perubahan' : 'Simpan tugas'}
            </button>}
        </div>
      </form>
    </section>
  )
}

export function PersonalTasks({ token, zone, createOnOpen, initialTask, searchOnOpen, initialPrefill }: {
  token: string; zone: string; createOnOpen: boolean; initialTask: string | null; searchOnOpen: boolean
  initialPrefill?: TaskPrefill
}) {
  const [tasks, setTasks] = useState<Task[]>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [formOpen, setFormOpen] = useState(createOnOpen)
  const [editing, setEditing] = useState<Task>()
  const [prefill, setPrefill] = useState(initialPrefill)
  const [panel, setPanel] = useState<TaskPanel | undefined>(() =>
    initialTask && searchOnOpen ? { taskId: initialTask, kind: 'search' } : undefined)
  const [savingStatus, setSavingStatus] = useState<string>()
  const [savingProposal, setSavingProposal] = useState(false)
  const [statusError, setStatusError] = useState<{ taskId: string; message: string }>()
  const [deleting, setDeleting] = useState<Task>()
  const [deleteNotice, setDeleteNotice] = useState('')
  const addButton = useRef<HTMLButtonElement>(null)
  const loadRequest = useRef<AbortController>(null)
  const initialRow = useRef<HTMLLIElement>(null)
  const proposalPanel = useRef<HTMLElement>(null)
  const linkedTaskFound = Boolean(initialTask && tasks?.some(task => task.id === initialTask))

  useEffect(() => {
    if (!linkedTaskFound) return
    initialRow.current?.scrollIntoView({ block: 'nearest' })
    if (!initialRow.current?.contains(document.activeElement)) initialRow.current?.focus({ preventScroll: true })
  }, [linkedTaskFound])

  useEffect(() => {
    if (panel?.kind === 'proposal') proposalPanel.current?.focus()
  }, [panel])

  useEffect(() => {
    const controller = new AbortController()
    loadRequest.current = controller

    async function loadTasks() {
      try {
        const response = await fetch(tasksUrl, {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Task list request failed')
        const result: Task[] = await response.json()
        if (!controller.signal.aborted) {
          setTasks(result)
          setLoadFailed(false)
        }
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true)
      }
    }

    void loadTasks()
    return () => controller.abort()
  }, [token, reload])

  function closeForm() {
    const editId = editing?.id
    setFormOpen(false)
    setEditing(undefined)
    setPrefill(undefined)
    requestAnimationFrame(() => {
      const editButton = editId ? document.getElementById(`edit-tugas-${editId}`) : null
      if (editButton && !(editButton as HTMLButtonElement).disabled) editButton.focus()
      else addButton.current?.focus()
    })
  }

  function saveTask(task: Task) {
    loadRequest.current?.abort()
    setTasks(current =>
      [...(current ?? []).filter(existing => existing.id !== task.id), task].sort((first, second) =>
        priorities[second.priority].rank - priorities[first.priority].rank
        || deadlineOrder(first.due_at) - deadlineOrder(second.due_at)
        || first.id.localeCompare(second.id),
      ),
    )
    setLoadFailed(false)
    setReload(current => current + 1)
    closeForm()
    if (editing) {
      setPanel(current => current?.taskId === task.id ? undefined : current)
    } else if (prefill?.slot) {
      window.history.replaceState(window.history.state, '', '#tugas-personal')
      setPanel({ taskId: task.id, kind: 'proposal', slot: prefill.slot })
    }
  }

  function togglePanel(taskId: string, kind: 'search' | 'schedule') {
    setPanel(current => current?.taskId === taskId && current.kind === kind ? undefined : { taskId, kind })
  }

  function leaveProposal(taskId: string, search = false) {
    setPanel(search ? { taskId, kind: 'search' } : undefined)
    requestAnimationFrame(() => document.getElementById(`cari-waktu-action-${taskId}`)?.focus())
  }

  function updateSchedule(taskId: string, result: Pick<ChangedSchedule, 'scheduled_sessions' | 'first_scheduled_at'>) {
    loadRequest.current?.abort()
    setTasks(current => current?.map(task => task.id === taskId ? { ...task, ...result } : task))
    setReload(current => current + 1)
  }

  async function changeCompletion(task: Task) {
    if (savingStatus) return
    const completed = !task.completed
    setSavingStatus(task.id)
    setStatusError(undefined)
    try {
      const response = await fetch(`${tasksUrl}/${task.id}/completion`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ completed }),
      })
      if (!response.ok) throw new Error('Task completion update failed')
      loadRequest.current?.abort()
      setTasks(current => current?.map(entry => entry.id === task.id ? { ...entry, completed } : entry))
      if (completed) setPanel(current => current?.taskId === task.id ? undefined : current)
      setReload(current => current + 1)
    } catch {
      setStatusError({ taskId: task.id, message: 'Status tugas gagal disimpan. Coba lagi.' })
    } finally {
      setSavingStatus(undefined)
    }
  }

  function removeTask(task: Task) {
    loadRequest.current?.abort()
    setTasks(current => current?.filter(entry => entry.id !== task.id))
    setPanel(current => current?.taskId === task.id ? undefined : current)
    setDeleting(undefined)
    setDeleteNotice(`${task.title} berhasil dihapus.`)
    setReload(current => current + 1)
    addButton.current?.focus()
  }

  return (
    <>
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Tugas Personal</h1>
      <button
        ref={addButton}
        type="button"
        aria-expanded={formOpen}
        aria-controls={formOpen ? (editing ? 'form-edit-tugas' : 'form-tambah-tugas') : undefined}
        disabled={formOpen}
        onClick={() => setFormOpen(true)}
        className={primaryButton}
      >
        <span aria-hidden="true" className="text-lg leading-none">+</span>
        Tambah tugas
      </button>
    </div>

    {deleteNotice && <p role="status" className="mb-4 text-sm font-semibold wrap-anywhere text-emerald-800">{deleteNotice}</p>}
    {deleting && <DeletePersonalTaskDialog title={deleting.title} savedCount={deleting.scheduled_sessions ?? 0}
      url={`${tasksUrl}/${deleting.id}`} token={token} onCancel={() => setDeleting(undefined)}
      onDeleted={() => removeTask(deleting)} />}
    <div className={formOpen ? 'grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_21rem]' : ''}>
      {formOpen && <TaskForm key={editing?.id ?? 'create'} token={token} zone={zone} prefill={prefill} task={editing}
        onCancel={closeForm} onSaved={saveTask} onManageSchedule={() => {
          if (!editing) return
          closeForm()
          setPanel({ taskId: editing.id, kind: 'schedule' })
          setReload(current => current + 1)
        }} />}
      <section aria-labelledby="list-heading" className="min-w-0 rounded-xl border border-slate-200 bg-white shadow-sm">
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 sm:px-6">
          <h2 id="list-heading" className="text-base font-semibold">Daftar tugas</h2>
          {tasks && (
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-700">
              {tasks.length} tugas
            </span>
          )}
        </div>

        {loadFailed && (
          <div className="flex flex-wrap items-center gap-3 px-5 py-5 sm:px-6">
            <p role="alert" className="text-sm text-rose-700">Gagal memuat daftar tugas.</p>
            <button
              type="button"
              className={secondaryButton}
              onClick={() => {
                setLoadFailed(false)
                setReload(current => current + 1)
              }}
            >
              Coba lagi
            </button>
          </div>
        )}
        {!tasks && !loadFailed && (
          <p role="status" className="px-5 py-8 text-sm text-slate-600 sm:px-6">Memuat tugas…</p>
        )}
        {tasks?.length === 0 && !loadFailed && (
          <div className="px-5 py-10 text-center sm:px-6">
            <p className="text-sm font-semibold">Belum ada tugas</p>
            <p className="mt-1 text-sm text-slate-600">Pilih Tambah tugas untuk mencatat tugas pertama.</p>
          </div>
        )}
        {tasks && initialTask && !linkedTaskFound && <p role="status" className="px-5 py-3 text-sm text-slate-600">Tugas yang diminta tidak ditemukan.</p>}
        {tasks && tasks.length > 0 && (
          <>
            <div aria-hidden="true" className={`hidden bg-slate-50 py-2.5 text-xs font-semibold text-slate-600 md:grid ${taskColumns}`}>
              <span>Judul &amp; status</span>
              <span>Durasi</span>
              <span>Deadline</span>
              <span>Prioritas</span>
              <span>Aksi</span>
            </div>
            <ul className="divide-y divide-slate-100">
              {tasks.map(task => {
                const savedCount = task.scheduled_sessions ?? 0
                const scheduled = savedCount === task.session_count
                const overdue = isTaskOverdue(task, Date.now())
                const canSearch = !task.completed && !overdue
                const open = panel?.taskId === task.id && (panel.kind !== 'search' || canSearch) ? panel.kind : undefined
                return (
                <li
                  key={task.id}
                  ref={task.id === initialTask ? initialRow : undefined}
                  tabIndex={task.id === initialTask ? -1 : undefined}
                  className={open ? 'bg-indigo-50/25' : undefined}
                >
                  <div className={`grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 px-5 py-4 text-sm md:items-center ${taskColumns}`}>
                    <div className="col-start-1 row-start-1 min-w-0">
                      <p className="font-semibold wrap-anywhere text-slate-950">{task.title}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                        {task.completed ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 font-semibold text-emerald-900">
                            <span aria-hidden="true">✓</span>Selesai
                          </span>
                        ) : (
                          <span className={`inline-flex items-center rounded-full px-2 py-0.5 font-semibold ${scheduled
                            ? 'bg-indigo-100 text-indigo-900'
                            : savedCount > 0
                            ? 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-200'
                            : 'bg-slate-100 text-slate-700'}`}>
                            {scheduled ? 'Terjadwal' : savedCount ? 'Terjadwal sebagian' : 'Belum terjadwal'}
                            {task.session_count > 1 && ` · ${savedCount}/${task.session_count} sesi`}
                          </span>
                        )}
                      </div>
                    </div>
                    <p className="text-slate-700 tabular-nums">
                      <span className="sr-only">Durasi </span>{task.session_count > 1 ? `${task.session_count} hari × ` : ''}{formatDuration(task.duration_minutes)}
                    </p>
                    <div className="col-start-1 row-start-3 min-w-0 wrap-anywhere text-slate-600 md:col-start-auto md:row-start-auto">
                      {task.due_at ? (
                        <time dateTime={task.due_at}>
                          <span className="sr-only">Deadline </span>{formatInstant(Date.parse(task.due_at), zone)} {zoneLabel(zone)}
                        </time>
                      ) : 'Tanpa deadline'}
                      {overdue && <div className="mt-1"><OverdueTaskBadge /></div>}
                    </div>
                    <span className="col-start-2 row-span-2 row-start-2 justify-self-end md:col-start-auto md:row-span-1 md:row-start-auto md:justify-self-start">
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${priorities[task.priority].badge}`}>
                        <span className="sr-only">Prioritas </span>{priorities[task.priority].label}
                      </span>
                    </span>
                    <div className="contents md:flex md:items-start md:justify-between md:gap-2">
                    <div className="col-span-2 row-start-4 flex min-w-0 flex-wrap items-center gap-2 pt-1 md:flex-col md:items-start md:pt-0">
                      {canSearch && !scheduled && <button type="button" id={`cari-waktu-action-${task.id}`}
                        disabled={savingProposal} aria-label={`Cari waktu untuk ${task.title}`}
                        aria-expanded={open === 'search'} aria-controls={open === 'search' ? `cari-waktu-${task.id}` : undefined}
                        onClick={() => togglePanel(task.id, 'search')}
                        className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-left text-xs font-semibold text-indigo-800 hover:bg-indigo-100 focus-visible:outline-2 focus-visible:outline-indigo-600">
                        {savedCount ? `Cari waktu (${task.session_count - savedCount} sesi)` : 'Cari waktu'}
                      </button>}
                      {savedCount > 0 && <button type="button" disabled={savingProposal} aria-expanded={open === 'schedule'}
                        aria-controls={open === 'schedule' ? `kelola-${task.id}` : undefined}
                        onClick={() => togglePanel(task.id, 'schedule')}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-600">
                        Kelola jadwal
                      </button>}
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {savedCount === 0 && <button type="button" id={`edit-tugas-${task.id}`}
                          aria-label={`Edit tugas ${task.title}`} disabled={formOpen || savingProposal}
                          onClick={() => { setEditing(task); setFormOpen(true) }}
                          className="rounded-sm py-0.5 text-xs font-semibold text-indigo-800 underline underline-offset-2 disabled:opacity-60">Edit tugas</button>}
                        {task.first_scheduled_at && <a href={calendarLink(task.first_scheduled_at, zone)} className="rounded-sm py-0.5 text-xs font-semibold text-indigo-800 underline underline-offset-2">Lihat di Kalender</a>}
                        <button type="button" disabled={Boolean(savingStatus) || savingProposal} onClick={() => void changeCompletion(task)} className="rounded-sm py-0.5 text-xs font-semibold text-slate-700 underline underline-offset-2 hover:text-indigo-800 disabled:opacity-60">
                          {savingStatus === task.id ? 'Menyimpan…' : task.completed ? 'Aktifkan kembali' : 'Tandai selesai'}
                        </button>
                      </div>
                    </div>
                      <PersonalTaskDeleteMenu title={task.title} disabled={formOpen || savingProposal || savingStatus === task.id}
                        onSelect={() => { setDeleteNotice(''); setDeleting(task) }} />
                    </div>
                  </div>
                  {overdue && <p className="px-5 pb-4 text-sm text-slate-700 sm:px-6">Pencarian waktu baru memerlukan deadline yang masih memungkinkan sesi selesai.</p>}
                  {statusError?.taskId === task.id && <p role="alert" className="px-5 pb-4 text-sm text-rose-800 sm:px-6">{statusError.message}</p>}
                  {open === 'proposal' && panel?.kind === 'proposal' && (
                    <section ref={proposalPanel} tabIndex={-1} aria-label="Lanjutkan usulan Asisten"
                      className="mx-5 mb-4 rounded-xl border border-violet-200 bg-violet-50/60 p-3 sm:mx-6">
                      <p className="text-sm font-semibold">Usulan dari Asisten</p>
                      {task.session_count !== 1 ||
                        Date.parse(panel.slot.ends_at) - Date.parse(panel.slot.starts_at) !== task.duration_minutes * 60_000 ? (
                        <>
                          <p className="mt-1 text-sm text-slate-700"><SessionTime slot={panel.slot} zone={zone} /></p>
                          <p role="alert" className="mt-1 text-sm text-rose-700">{task.session_count !== 1
                            ? 'Usulan ini hanya memuat satu sesi. Cari waktu untuk semua sesi tugas.'
                            : 'Durasi tugas berubah dan tidak lagi cocok dengan slot usulan.'}</p>
                          <div className="mt-3 flex flex-wrap gap-2">
                            {canSearch && <button type="button" className={primaryButton}
                              onClick={() => leaveProposal(task.id, true)}>Cari waktu</button>}
                            <button type="button" className={secondaryButton}
                              onClick={() => leaveProposal(task.id)}>Batal konfirmasi</button>
                          </div>
                        </>
                      ) : (
                        <ScheduleResult
                          suggestion={{ task, slots: [panel.slot], requested_sessions: 1, missing_sessions: 0, time_zone: zone, message: null }}
                          token={token} zone={zone} saveLabel="Konfirmasi simpan" retryLabel="Cari waktu"
                          onRetry={() => leaveProposal(task.id, true)}
                          onCancel={() => leaveProposal(task.id)} onSavingChange={setSavingProposal}
                          onSaved={result => updateSchedule(task.id, {
                            scheduled_sessions: result.session_count, first_scheduled_at: result.starts_at,
                          })} />
                      )}
                    </section>
                  )}
                  {open === 'search' && (
                    <TaskTimeSearch id={`cari-waktu-${task.id}`} url={`${tasksUrl}/${task.id}/slot-suggestion`} token={token} zone={zone}
                      duration={task.duration_minutes} dueAt={task.due_at}
                      requestedSessions={task.session_count - savedCount}
                      onSaved={result => updateSchedule(task.id, {
                        scheduled_sessions: result.session_count,
                        first_scheduled_at: task.first_scheduled_at && Date.parse(task.first_scheduled_at) < Date.parse(result.starts_at)
                          ? task.first_scheduled_at : result.starts_at,
                      })} />
                  )}
                  {open === 'schedule' && (
                    <Suspense fallback={<p role="status" className="px-5 py-3 text-sm text-slate-600">Memuat sesi…</p>}>
                      <PersonalSchedule taskId={task.id} title={task.title} sessionCount={task.session_count} token={token} zone={zone}
                        duration={task.duration_minutes} dueAt={task.due_at}
                        onChanged={result => updateSchedule(task.id, { scheduled_sessions: result.scheduled_sessions, first_scheduled_at: result.first_scheduled_at })}
                        onRefresh={() => setReload(current => current + 1)}
                        canSearch={canSearch} onFindMissing={() => setPanel({ taskId: task.id, kind: 'search' })} />
                    </Suspense>
                  )}
                </li>
                )
              })}
            </ul>
          </>
        )}
      </section>
    </div>
    </>
  )
}
