import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'

type Priority = 'low' | 'medium' | 'high'

type Task = {
  id: string
  title: string
  duration_minutes: number
  due_at: string
  priority: Priority
}

type PersonalTasksProps = {
  token: string
  displayName: string
  email: string | undefined
  onSignOut: () => void
  signingOut: boolean
  signOutError: string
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

const primaryButton =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-wait disabled:opacity-60'
const secondaryButton =
  'rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60'
const inputClass =
  'mt-2 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600'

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
  const [error, setError] = useState('')

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return

    const fields = new FormData(event.currentTarget)
    const title = String(fields.get('title')).trim()
    const durationMinutes = Number(fields.get('duration_minutes'))
    const localDueAt = String(fields.get('due_at'))
    // datetime-local carries no offset. The entered wall time always means WIB.
    const dueAt = `${localDueAt}:00+07:00`

    if (!title || Array.from(title).length > 200) {
      setError('Judul harus berisi 1–200 karakter.')
      return
    }
    if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > maxDuration) {
      setError('Masukkan durasi dalam menit sebagai bilangan bulat positif.')
      return
    }
    if (!localDueAt || Number.isNaN(Date.parse(dueAt))) {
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
          Estimasi durasi (menit)
          <input name="duration_minutes" type="number" min={1} max={maxDuration} step={1} required className={inputClass} />
        </label>
        <label className="block text-sm font-medium">
          Tenggat (WIB)
          <input name="due_at" type="datetime-local" step={60} required className={inputClass} />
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

export function PersonalTasks({
  token, displayName, email, onSignOut, signingOut, signOutError,
}: PersonalTasksProps) {
  const [tasks, setTasks] = useState<Task[]>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [reload, setReload] = useState(0)
  const [formOpen, setFormOpen] = useState(false)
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
        || Date.parse(first.due_at) - Date.parse(second.due_at)
        || first.id.localeCompare(second.id),
      ),
    )
    setLoadFailed(false)
    setReload(current => current + 1)
    closeForm()
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-7">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="grid size-9 place-items-center rounded-xl bg-indigo-600 text-sm font-bold text-white">R</span>
            <span className="text-lg font-semibold tracking-tight">Rangkai</span>
          </div>
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <div className="min-w-0 max-w-44 sm:max-w-64">
              <p className="truncate text-sm font-semibold" title={displayName}>{displayName}</p>
              <p className="truncate text-xs text-slate-600" title={email}>{email}</p>
            </div>
            <button type="button" onClick={onSignOut} disabled={signingOut} className={secondaryButton}>
              {signingOut ? 'Sedang keluar…' : 'Keluar'}
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1440px] lg:grid lg:min-h-[calc(100vh-73px)] lg:grid-cols-[13rem_minmax(0,1fr)]">
        <aside className="hidden border-r border-slate-200 bg-white px-4 py-7 lg:block">
          <nav aria-label="Ruang Personal" className="space-y-3">
            <p className="px-3 text-xs font-semibold tracking-wide text-slate-600">RUANG PERSONAL</p>
            <a
              href="#tugas-personal"
              aria-current="page"
              className="block rounded-lg bg-indigo-50 px-3 py-2.5 text-sm font-semibold text-indigo-800 focus-visible:outline-2 focus-visible:outline-indigo-600"
            >
              Tugas Personal
            </a>
          </nav>
        </aside>

        <main id="tugas-personal" className="min-w-0 px-4 py-7 sm:px-7 lg:px-8 lg:py-9">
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
          {signOutError && <p role="alert" className="mb-4 text-sm text-rose-700">{signOutError}</p>}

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
                  <div aria-hidden="true" className="hidden grid-cols-[minmax(0,1fr)_6rem_11rem_5rem] gap-3 bg-slate-50 px-6 py-2.5 text-xs font-semibold text-slate-600 sm:grid">
                    <span>Judul</span>
                    <span>Durasi</span>
                    <span>Tenggat</span>
                    <span>Prioritas</span>
                  </div>
                  <ul className="divide-y divide-slate-100">
                    {tasks.map(task => (
                      <li key={task.id} className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 px-5 py-4 text-sm sm:grid-cols-[minmax(0,1fr)_6rem_11rem_5rem] sm:px-6">
                        <p className="col-span-2 font-semibold wrap-anywhere sm:col-span-1">{task.title}</p>
                        <p className="text-slate-600">
                          <span className="sr-only">Durasi </span>{task.duration_minutes} menit
                        </p>
                        <time dateTime={task.due_at} className="col-start-1 row-start-3 text-slate-600 sm:col-start-auto sm:row-start-auto">
                          <span className="sr-only">Tenggat </span>{dueFormatter.format(new Date(task.due_at))} WIB
                        </time>
                        <span className="col-start-2 row-span-2 row-start-2 justify-self-end sm:col-start-auto sm:row-span-1 sm:row-start-auto sm:justify-self-start">
                          <span className={`inline-flex rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${priorities[task.priority].badge}`}>
                            <span className="sr-only">Prioritas </span>{priorities[task.priority].label}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </section>
          </div>
        </main>
      </div>
    </div>
  )
}
