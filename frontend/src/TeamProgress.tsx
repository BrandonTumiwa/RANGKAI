import { useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'

export const workStatusLabels = { not_started: 'Belum mulai', in_progress: 'Dikerjakan', done: 'Selesai' } as const
export type WorkStatus = keyof typeof workStatusLabels

export function TeamCancelledBadge() {
  return <span className="inline-flex w-fit rounded-full bg-slate-200 px-2 py-0.5 text-xs font-semibold text-slate-900">Dibatalkan</span>
}

export function TeamWorkStatusBadge({ status }: { status: WorkStatus }) {
  const colors = status === 'done' ? 'bg-emerald-100 text-emerald-900'
    : status === 'in_progress' ? 'bg-indigo-100 text-indigo-900' : 'bg-slate-100 text-slate-800'
  return <span className={`inline-flex w-fit items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${colors}`}>
    {status === 'done' && <span aria-hidden="true">✓</span>}{workStatusLabels[status]}
  </span>
}
export type ChecklistItem = { id: string; title: string; completed: boolean }
type ReportError = (message: string) => void
export type TeamWrite = (path: string, data: object, reportError: ReportError) => Promise<boolean>

export function ProjectNote({ note, editable, busy, onSave }: {
  note: string; editable: boolean; busy: boolean; onSave: (note: string) => Promise<boolean>
}) {
  const [editing, setEditing] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    if (await onSave(String(fields.get('note') ?? ''))) setEditing(false)
  }

  return <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Catatan proyek</h2>
      {editable && !editing && <button type="button" className={secondaryButton} disabled={busy} onClick={() => setEditing(true)}>Edit catatan</button>}
    </div>
    {editable && editing ? <form className="mt-3" onSubmit={save}>
      <label className="block text-sm font-medium">Tujuan, arahan, atau tautan
        <textarea name="note" defaultValue={note} maxLength={4000} rows={5} className={inputClass} autoFocus />
      </label>
      <div className="mt-3 flex flex-wrap gap-2">
        <button className={primaryButton} disabled={busy}>Simpan catatan</button>
        <button type="button" className={secondaryButton} disabled={busy} onClick={() => setEditing(false)}>Batal</button>
      </div>
    </form> : note ? <p className="mt-2 whitespace-pre-wrap wrap-anywhere text-sm text-slate-700">
      {note.split(/(https?:\/\/[^\s<>]+)/g).map((part, index) => index % 2
        ? <a key={index} className="font-medium text-indigo-800 underline" href={part} target="_blank" rel="noreferrer">{part}</a> : part)}
    </p> : <p className="mt-2 text-sm text-slate-600">Belum ada catatan proyek.</p>}
  </section>
}

export function TeamTaskProgress({ title, status, items, editable, busy, path, write, setStatus, toggleItem }: {
  title: string; status: WorkStatus; items: ChecklistItem[]; editable: boolean; busy: boolean; path: string; write: TeamWrite
  setStatus: (status: WorkStatus, reportError: ReportError) => Promise<boolean>
  toggleItem: (id: string, checked: boolean, reportError: ReportError) => Promise<boolean>
}) {
  const [editing, setEditing] = useState<string>()
  const [error, setError] = useState('')
  const completed = items.filter(item => item.completed).length
  const allChecked = items.length > 0 && completed === items.length

  async function save(action: (reportError: ReportError) => Promise<boolean>) {
    setError('')
    return action(setError)
  }

  async function saveItem(event: FormEvent<HTMLFormElement>, id?: string) {
    event.preventDefault()
    const form = event.currentTarget
    const fields = new FormData(form)
    if (await save(report => write(`${path}/checklist${id ? `/${id}` : ''}`, { title: fields.get('title') }, report))) {
      if (id) setEditing(undefined)
      else form.reset()
    }
  }

  return <section className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm">
    <h4 className="font-semibold">
      Progres pekerjaan {items.length > 0 && <>
        <span className="ml-1 font-normal text-slate-600" aria-live="polite" aria-atomic="true">· {completed} dari {items.length} selesai</span>
        <progress aria-label="Progres checklist" value={completed} max={items.length}
          className="ml-2 inline-block h-1.5 w-16 overflow-hidden rounded-full bg-slate-200 align-middle accent-indigo-600 [&::-moz-progress-bar]:bg-indigo-600 [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-indigo-600" />
      </>}
    </h4>
    <div className="mt-3 space-y-3">
      {editable ? <label className="block max-w-xs font-medium">Status pengerjaan
        <select aria-label={`Status pengerjaan ${title}`} className={inputClass} value={status} aria-disabled={busy}
          onChange={event => {
            if (busy) return
            const next = event.currentTarget.value as WorkStatus
            void save(report => setStatus(next, report))
          }}>
          {Object.entries(workStatusLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </select>
      </label> : <p>Status pengerjaan · <strong>{workStatusLabels[status]}</strong></p>}
      <section className="border-t border-slate-200 pt-3" aria-label={`Checklist ${title}`}>
        <h4 className="font-semibold">Checklist</h4>
        {items.length === 0 && <p className="mt-1 text-slate-600">Belum ada item</p>}
        <ul className="mt-1 divide-y divide-slate-200">
          {items.map(item => <li key={item.id} className="py-2">
            {editable && editing === item.id ? <form className="space-y-2" onSubmit={event => void saveItem(event, item.id)}>
              <label className="block font-medium">Judul item<input name="title" defaultValue={item.title} maxLength={200} required className={inputClass} autoFocus /></label>
              <div className="flex flex-wrap gap-2">
                <button className={primaryButton} disabled={busy}>Simpan item</button>
                <button type="button" className={secondaryButton} disabled={busy} onClick={() => setEditing(undefined)}>Batal</button>
              </div>
            </form> : <div className="flex flex-wrap items-center justify-between gap-2">
              {editable ? <label className="flex min-w-0 flex-1 items-start gap-2 wrap-anywhere">
                <input className="mt-0.5 size-4 shrink-0 accent-indigo-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
                  type="checkbox" checked={item.completed} aria-disabled={busy}
                  onChange={event => {
                    if (busy) return
                    const checked = event.currentTarget.checked
                    void save(report => toggleItem(item.id, checked, report))
                  }} />
                <span className={item.completed ? 'text-slate-600 line-through decoration-slate-400' : undefined}>{item.title}</span>
              </label> : <p className="min-w-0 wrap-anywhere"><span className={item.completed ? 'text-slate-600 line-through decoration-slate-400' : undefined}>{item.title}</span> · <span className="text-slate-600">{item.completed ? 'Selesai' : 'Belum selesai'}</span></p>}
              {editable && <div className="flex shrink-0 gap-2">
                <button type="button" aria-label={`Edit ${item.title}`} className={`${secondaryButton} px-2 py-1 text-xs`} disabled={busy} onClick={() => setEditing(item.id)}>Edit</button>
                <button type="button" aria-label={`Hapus ${item.title}`} className={`${secondaryButton} px-2 py-1 text-xs`} disabled={busy} onClick={() => void save(report => write(`${path}/checklist/${item.id}/delete`, {}, report))}>Hapus</button>
              </div>}
            </div>}
          </li>)}
        </ul>
        {editable && <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={event => void saveItem(event)}>
          <label className="min-w-0 grow basis-48 font-medium">Item baru<input name="title" maxLength={200} required className={inputClass} /></label>
          <button className={secondaryButton} disabled={busy}>Tambah item</button>
        </form>}
      </section>
      {allChecked && status !== 'done' && <div className="flex flex-wrap items-center gap-2 rounded-lg bg-emerald-50 p-3 text-emerald-900">
        <p className="font-medium">Semua item checklist selesai</p>
        {editable && <button type="button" className={secondaryButton} aria-disabled={busy}
          onClick={() => { if (!busy) void save(report => setStatus('done', report)) }}>Tandai tugas selesai</button>}
      </div>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-900">Perubahan gagal disimpan. {error}</p>}
    </div>
  </section>
}
