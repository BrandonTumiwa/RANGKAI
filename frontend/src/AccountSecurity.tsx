import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton, secondaryButton } from './personalStyles'
import { changeAccountPassword } from './supabase'

export function AccountSecurity({ userId, email }: { userId: string; email: string }) {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const pending = useRef(false)

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const current = String(fields.get('current_password') ?? '')
    const next = String(fields.get('new_password') ?? '')
    const confirmation = String(fields.get('confirm_password') ?? '')
    setError('')
    setSuccess('')
    if (next !== confirmation) {
      setError('Kata sandi baru dan konfirmasinya tidak cocok.')
      form.querySelector<HTMLInputElement>('input[name="confirm_password"]')?.focus()
      return
    }
    if (next === current) {
      setError('Gunakan kata sandi baru yang berbeda dari kata sandi saat ini.')
      return
    }

    pending.current = true
    setSaving(true)
    try {
      const result = await changeAccountPassword(userId, email, current, next)
      if (result.status === 'changed') {
        form.reset()
        setSuccess(result.sessionRestored ? 'Kata sandi berhasil diubah.'
          : 'Kata sandi berhasil diubah. Masuk kembali dengan kata sandi baru.')
      } else if (result.code === 'over_request_rate_limit') {
        setError('Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi.')
      } else if (result.status === 'verification_failed' || result.code === 'current_password_mismatch') {
        setError(result.code === 'invalid_credentials' || result.code === 'current_password_mismatch'
          ? 'Kata sandi saat ini salah.' : 'Verifikasi akun gagal. Periksa koneksi, lalu coba lagi.')
      } else if (result.code === 'weak_password') {
        setError('Kata sandi baru belum memenuhi aturan keamanan. Gunakan kata sandi yang lebih kuat.')
      } else if (result.code === 'same_password') {
        setError('Gunakan kata sandi baru yang berbeda dari kata sandi saat ini.')
      } else if (result.code === 'insufficient_aal' || result.code === 'reauthentication_needed') {
        setError('Supabase meminta verifikasi tambahan. Hubungi pengelola akun untuk melanjutkan.')
      } else {
        setError('Perubahan kata sandi belum terkonfirmasi. Coba masuk kembali untuk memeriksanya.')
      }
    } catch {
      setError('Layanan keamanan belum bisa dihubungi. Coba lagi.')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="settings-security" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 id="settings-security" className="text-lg font-semibold text-slate-950">Keamanan akun</h2>
      <p className="mt-1 text-sm text-slate-600">Perbarui kata sandi untuk akun yang masuk menggunakan email.</p>
      <details className="mt-3">
        <summary className={`${secondaryButton} inline-flex cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>Ubah kata sandi</summary>
        <form className="mt-4 max-w-sm space-y-3" onSubmit={submit} aria-busy={saving}
          onChange={() => { setError(''); setSuccess('') }}>
          <fieldset disabled={saving} className="min-w-0 space-y-3">
            <label className="block text-sm font-semibold">
              Kata sandi saat ini
              <input name="current_password" type="password" autoComplete="current-password" className={inputClass} required />
            </label>
            <label className="block text-sm font-semibold">
              Kata sandi baru
              <input name="new_password" type="password" autoComplete="new-password" className={inputClass} required />
            </label>
            <label className="block text-sm font-semibold">
              Konfirmasi kata sandi baru
              <input name="confirm_password" type="password" autoComplete="new-password" className={inputClass} required />
            </label>
            <button type="submit" className={primaryButton}>{saving ? 'Memverifikasi…' : 'Simpan kata sandi'}</button>
          </fieldset>
          {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
          {success && <p role="status" className="text-sm text-emerald-800">{success}</p>}
        </form>
      </details>
    </section>
  )
}
