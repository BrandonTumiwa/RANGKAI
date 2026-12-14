import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'
import type { TeamTask } from './TeamWorkspace'

export type TaskAction = 'edit' | 'delete' | 'cancel'
export type TaskText = { title: string; description: string }

export function TeamTaskActions({ title, busy, cancelled, canCancel, onSelect }: {
  title: string; busy: boolean; cancelled: boolean; canCancel: boolean; onSelect: (action: TaskAction) => void
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)

  function select(action: TaskAction) {
    if (menu.current) menu.current.open = false
    trigger.current?.focus()
    onSelect(action)
  }

  return <details ref={menu} className="relative shrink-0" onKeyDown={event => {
    if (event.key === 'Escape' && menu.current?.open) {
      event.stopPropagation()
      menu.current.open = false
      trigger.current?.focus()
    }
  }}>
    <summary ref={trigger} aria-label={`Opsi tugas ${title}`}
      className={`${secondaryButton} cursor-pointer list-none px-3 py-1.5 text-lg leading-none [&::-webkit-details-marker]:hidden`}>
      <span aria-hidden="true">⋯</span>
    </summary>
    <div className="absolute right-0 z-10 mt-1 grid min-w-36 gap-1 rounded-lg border border-slate-200 bg-white p-1.5 shadow-md">
      {!cancelled && <button type="button" disabled={busy} className="rounded px-3 py-2 text-left text-sm hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-indigo-600"
        onClick={() => select('edit')}>Edit tugas</button>}
      {canCancel && <button type="button" disabled={busy} className="rounded px-3 py-2 text-left text-sm text-rose-800 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-700"
        onClick={() => select('cancel')}>Batalkan tugas</button>}
      <button type="button" disabled={busy} className="rounded px-3 py-2 text-left text-sm text-rose-800 hover:bg-rose-50 focus-visible:outline-2 focus-visible:outline-rose-700"
        onClick={() => select('delete')}>Hapus permanen</button>
    </div>
  </details>
}

export function TeamTaskDialog({ action, task, onClose, onConfirm }: {
  action: TaskAction; task: TeamTask; onClose: () => void
  onConfirm: (text: TaskText | undefined, reportError: (message: string) => void) => Promise<boolean>
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const locked = useRef(false)
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')
  const id = useId()
  const deleting = action === 'delete'
  const cancelling = action === 'cancel'
  const editing = action === 'edit'
  const heading = cancelling ? 'Batalkan tugas' : deleting ? 'Hapus permanen' : 'Edit tugas'
  const workingLabel = cancelling ? 'Membatalkan…' : deleting ? 'Menghapus…' : 'Menyimpan…'
  const submitLabel = deleting ? 'Hapus permanen' : cancelling ? 'Batalkan tugas' : 'Simpan perubahan'
  const impacts = [
    'Tugas akan ditandai Dibatalkan.',
    task.proposals.some(proposal => proposal.status === 'pending') && 'Usulan yang menunggu persetujuan akan ditutup.',
    task.slot && Date.parse(task.slot.starts_at) > Date.now() && 'Slot mendatang akan dibebaskan.',
    task.unavailability && 'Tindak lanjut berhalangan untuk tugas ini akan ditutup.',
  ].filter(Boolean).join(' ')

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { if (element?.open) element.close() }
  }, [])

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current) return
    setError('')
    let text: TaskText | undefined
    if (editing) {
      const fields = new FormData(event.currentTarget)
      text = { title: String(fields.get('title') ?? '').trim(), description: String(fields.get('description') ?? '').trim() }
      if (!text.title) { setError('Isi judul tugas.'); return }
    }
    locked.current = true
    setWorking(true)
    try {
      if (await onConfirm(text, setError)) onClose()
    } finally {
      locked.current = false
      setWorking(false)
    }
  }

  return <dialog ref={dialog} aria-labelledby={id} aria-describedby={editing ? undefined : `${id}-description`}
    className="m-auto max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/40"
    onCancel={event => { event.preventDefault(); if (!locked.current) onClose() }}>
    <form onSubmit={event => void submit(event)} className="space-y-4">
      <h2 id={id} className="text-xl font-semibold">{heading}</h2>
      {!editing ? <p id={`${id}-description`} className="text-sm wrap-anywhere">
        {deleting ? <>Hapus <strong>{task.title}</strong> secara permanen? Semua sesi tugas ini akan hilang dari Kalender Tim dan Personal, dan slotnya dapat digunakan kembali. Usulan jadwal, riwayat perpanjangan deadline, checklist, dan notifikasi terkait juga akan dihapus. Tindakan ini tidak dapat diurungkan.</>
          : <>Batalkan <strong>{task.title}</strong>? {impacts}</>}
      </p> : <fieldset className="space-y-3" disabled={working}>
        <label className="block text-sm font-medium">Judul
          <input name="title" defaultValue={task.title} required maxLength={200} className={inputClass} autoFocus />
        </label>
        <label className="block text-sm font-medium">Deskripsi
          <textarea name="description" defaultValue={task.description} rows={4} maxLength={2000} className={inputClass} />
        </label>
      </fieldset>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      <p className="sr-only" role="status">{working ? workingLabel : ''}</p>
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" className={secondaryButton} disabled={working} autoFocus={!editing} onClick={onClose}>Batal</button>
        <button disabled={working} className={!editing
          ? 'rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700 disabled:opacity-60'
          : primaryButton}>
          {working ? workingLabel : submitLabel}
        </button>
      </div>
    </form>
  </dialog>
}
