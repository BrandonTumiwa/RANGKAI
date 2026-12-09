import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'
import { TaskTimeSearch } from './TaskTimeSearch'

type Priority = 'low' | 'medium' | 'high'

type Task = {
  id: string
  title: string
  duration_minutes: number
  due_at: string | null
  session_count: number
  priority: Priority
}

const tasksUrl = '/api/personal-tasks'
const maxDuration = 2_147_483_647
const dueFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta',
  dateStyle: 'medium',
  timeStyle: 'short',
})
const priorities = {
  low: { label: 'Low', rank: 0, badge: 'bg-emerald-50 text-emerald-800 ring-emerald-200' },
  medium: { label: 'Medium', rank: 1, badge: 'bg-amber-50 text-amber-900 ring-amber-200' },
  high: { label: 'High', rank: 2, badge: 'bg-rose-50 text-rose-800 ring-rose-200' },
}

function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  return [hours && `${hours} jam`, remainder && `${remainder} menit`].filter(Boolean).join(' ')
}

function deadlineOrder(dueAt: string | null) {
  return dueAt === null ? Infinity : Date.parse(dueAt)
}

function TaskForm({
  token,
  onCancel,
  onCreated,
}: {
  token: string
  onCancel: () => void
  onCreated: (task: Task) => void
}) {
  const [saving, setSaving] = useState(false)
  const [severalDays, setSeveralDays] = useState(false)
  const [error, setError] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return

    const fields = new FormData(event.currentTarget)
    const title = String(fields.get('title')).trim()
    const hours = Number(fields.get('hours'))
    const minutes = Number(fields.get('minutes'))
    const durationMinutes = hours * 60 + minutes
    const sessionCount = severalDays ? Number(fields.get('session_count')) : 1
    const localDueAt = String(fields.get('due_at'))
    // datetime-local carries no offset. The entered wall time always means WIB.
    const dueAt = localDueAt ? `${localDueAt}:00+07:00` : null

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
    if (dueAt !== null && Number.isNaN(Date.parse(dueAt))) {
      setError('Masukkan tanggal dan waktu tenggat yang valid.')
      return
    }

    setError('')
    setSaving(true)
    try {
      const response = await fetch(tasksUrl, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          duration_minutes: durationMinutes,
          session_count: sessionCount,
          due_at: dueAt,
          priority: fields.get('priority'),
        }),
      })
      if (!response.ok) throw new Error('Task creation failed')
      const task: Task = await response.json()
      onCreated(task)
    } catch {
      setError('Tugas gagal disimpan. Silakan coba lagi.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section id="form-tambah-tugas" aria-labelledby="form-heading" className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6 xl:order-2">
      <h2 id="form-heading" className="text-base font-semibold">Tambah tugas</h2>
      <form className="mt-5 space-y-4" onSubmit={save} aria-busy={saving}>
        <label className="block text-sm font-medium">
          Judul
          <input name="title" required autoFocus className={inputClass} />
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
            <input name="session_count" type="number" min={2} max={maxDuration} step={1} required className={inputClass} />
          </label>
        )}
        <fieldset>
          <legend className="text-sm font-medium">{severalDays ? 'Durasi per hari' : 'Estimasi durasi'}</legend>
          <div className="grid grid-cols-2 gap-3">
            <label className="block text-sm text-slate-700">
              Jam
              <input name="hours" type="number" min={0} max={Math.floor(maxDuration / 60)} step={1} defaultValue={0} required className={inputClass} />
            </label>
            <label className="block text-sm text-slate-700">
              Menit
              <input name="minutes" type="number" min={0} max={59} step={1} defaultValue={0} required className={inputClass} />
            </label>
          </div>
        </fieldset>
        <label className="block text-sm font-medium">
          Tenggat (opsional, WIB)
          <input name="due_at" type="datetime-local" step={60} className={inputClass} />
        </label>
        <label className="block text-sm font-medium">
          Prioritas
          <select name="priority" defaultValue="medium" className={inputClass}>
            <option value="low">Low</option>
            <option value="medium">Medium</option>
            <option value="high">High</option>
          </select>
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <button type="button" onClick={onCancel} disabled={saving} className={secondaryButton}>Batal</button>
          <button type="submit" disabled={saving} className={primaryButton}>
            {saving ? 'Menyimpan…' : 'Simpan tugas'}
          </button>
        </div>
      </form>
    </section>
  )
}

export function PersonalTasks({ token, createOnOpen }: { token: string; createOnOpen: boolean }) {
  const [tasks, setTasks] = useState<Task[]>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [formOpen, setFormOpen] = useState(createOnOpen)
  const [searchTaskId, setSearchTaskId] = useState<string>()
  const addButton = useRef<HTMLButtonElement>(null)
  const loadRequest = useRef<AbortController>(null)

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
    setFormOpen(false)
    addButton.current?.focus()
  }

  function addTask(task: Task) {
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
  }

  return (
    <>
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <h1 className="text-3xl font-semibold tracking-tight">Tugas Personal</h1>
      <button
        ref={addButton}
        type="button"
        aria-expanded={formOpen}
        aria-controls={formOpen ? 'form-tambah-tugas' : undefined}
        onClick={() => setFormOpen(true)}
        className={primaryButton}
      >
        <span aria-hidden="true" className="text-lg leading-none">+</span>
        Tambah tugas
      </button>
    </div>

    <div className={formOpen ? 'grid items-start gap-5 xl:grid-cols-[minmax(0,1fr)_21rem]' : ''}>
      {formOpen && <TaskForm token={token} onCancel={closeForm} onCreated={addTask} />}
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
        {tasks && tasks.length > 0 && (
          <>
            <div aria-hidden="true" className="hidden grid-cols-[minmax(0,1fr)_4.5rem_minmax(6rem,10rem)_4.5rem_auto] gap-3 bg-slate-50 px-6 py-2.5 text-xs font-semibold text-slate-600 sm:grid">
              <span>Judul</span>
              <span>Durasi</span>
              <span>Tenggat</span>
              <span>Prioritas</span>
              <span className="w-24 text-right">Aksi</span>
            </div>
            <ul className="divide-y divide-slate-100">
              {tasks.map(task => (
                <li key={task.id}>
                  <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-5 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_4.5rem_minmax(6rem,10rem)_4.5rem_auto] sm:px-6">
                    <p className="col-span-2 font-semibold wrap-anywhere sm:col-span-1">{task.title}</p>
                    <p className="text-slate-600">
                      <span className="sr-only">Durasi </span>{task.session_count > 1 ? `${task.session_count} hari × ` : ''}{formatDuration(task.duration_minutes)}
                    </p>
                    <div className="col-start-1 row-start-3 text-slate-600 sm:col-start-auto sm:row-start-auto">
                      {task.due_at ? (
                        <time dateTime={task.due_at}>
                          <span className="sr-only">Tenggat </span>{dueFormatter.format(new Date(task.due_at))} WIB
                        </time>
                      ) : 'Tanpa tenggat'}
                    </div>
                    <span className="col-start-2 row-span-2 row-start-2 justify-self-end sm:col-start-auto sm:row-span-1 sm:row-start-auto sm:justify-self-start">
                      <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${priorities[task.priority].badge}`}>
                        <span className="sr-only">Prioritas </span>{priorities[task.priority].label}
                      </span>
                    </span>
                    <button
                      type="button"
                      aria-label={`Cari waktu untuk ${task.title}`}
                      aria-expanded={searchTaskId === task.id}
                      aria-controls={searchTaskId === task.id ? `cari-waktu-${task.id}` : undefined}
                      onClick={() => setSearchTaskId(current => current === task.id ? undefined : task.id)}
                      className="col-span-2 mt-1 w-24 justify-self-start rounded-lg border border-indigo-200 px-2 py-1.5 text-xs font-semibold text-indigo-800 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-indigo-600 sm:col-span-1 sm:mt-0"
                    >
                      Cari waktu
                    </button>
                  </div>
                  {searchTaskId === task.id && (
                    <TaskTimeSearch id={`cari-waktu-${task.id}`} url={`${tasksUrl}/${task.id}/slot-suggestion`} token={token} sessionCount={task.session_count} />
                  )}
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </div>
    </>
  )
}
