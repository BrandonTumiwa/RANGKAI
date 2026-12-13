import { useEffect, useId, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { secondaryButton } from './personalStyles'

const deleteButton = 'rounded-lg bg-rose-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-rose-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-700 disabled:opacity-60'

export function PersonalTaskDeleteMenu({ title, disabled, onSelect }: {
  title: string; disabled: boolean; onSelect: () => void
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  const trigger = useRef<HTMLElement>(null)

  function closeMenu() {
    if (menu.current) menu.current.open = false
    trigger.current?.focus()
  }

  return (
    <details ref={menu} className="relative shrink-0" onKeyDown={event => {
      if (event.key === 'Escape' && menu.current?.open) {
        event.stopPropagation()
        closeMenu()
      }
    }}>
      <summary ref={trigger} aria-label={`Opsi tugas ${title}`}
        className={`${secondaryButton} cursor-pointer list-none px-3 py-1.5 text-lg leading-none [&::-webkit-details-marker]:hidden`}>
        <span aria-hidden="true">⋯</span>
      </summary>
      <div className="absolute right-0 z-10 mt-1 grid min-w-36 rounded-lg border border-slate-200 bg-white p-1.5 shadow-md">
        <button type="button" disabled={disabled} className="wrap-anywhere rounded px-3 py-2 text-left text-sm text-rose-800 hover:bg-slate-50 disabled:opacity-60"
          onClick={() => { closeMenu(); onSelect() }}>Hapus tugas</button>
      </div>
    </details>
  )
}

export function DeletePersonalTaskDialog({ title, savedCount, url, token, onCancel, onDeleted }: {
  title: string; savedCount: number; url: string; token: string; onCancel: () => void; onDeleted: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const [deleting, setDeleting] = useState(false)
  const [error, setError] = useState('')
  const id = useId()

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { if (element?.open) element.close() }
  }, [])

  function cancel() {
    if (pending.current) return
    dialog.current?.close()
    onCancel()
  }

  async function remove(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    pending.current = true
    setDeleting(true)
    setError('')
    const retryMessage = 'Penghapusan belum bisa dikonfirmasi. Coba lagi atau buka kembali daftar tugas.'
    try {
      const response = await fetch(url, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } })
      if (response.ok) {
        dialog.current?.close()
        onDeleted()
      } else if (response.status === 404) {
        setError('Tugas tidak ditemukan. Tutup dialog dan buka kembali daftar tugas.')
      } else if (response.status === 401 || response.status === 403) {
        setError('Akses ditolak. Masuk kembali dengan akun pemilik tugas.')
      } else {
        setError(retryMessage)
      }
    } catch {
      setError(retryMessage)
    } finally {
      pending.current = false
      setDeleting(false)
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={id} aria-describedby={`${id}-description`}
      onCancel={event => { event.preventDefault(); cancel() }}
      className="m-auto max-h-[calc(100%-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-2xl border border-slate-200 bg-white p-5 text-slate-900 shadow-xl backdrop:bg-slate-950/40">
      <form onSubmit={remove} className="space-y-4" aria-busy={deleting}>
        <h2 id={id} className="text-xl font-semibold">Hapus tugas</h2>
        <div id={`${id}-description`} className="space-y-1 text-sm wrap-anywhere">
          <p>Hapus <strong>{title}</strong> secara permanen?</p>
          {savedCount > 0 && <p>{savedCount} sesi tersimpan untuk tugas ini akan ikut dihapus dari Kalender.</p>}
        </div>
        {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
        <p role="status" className="sr-only">{deleting ? 'Menghapus tugas…' : ''}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" autoFocus disabled={deleting} onClick={cancel} className={secondaryButton}>Batal</button>
          <button type="submit" disabled={deleting} className={deleteButton}>{deleting ? 'Menghapus…' : 'Hapus tugas'}</button>
        </div>
      </form>
    </dialog>
  )
}
