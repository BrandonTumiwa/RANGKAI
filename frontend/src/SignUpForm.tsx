import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton } from './personalStyles'
import { supabase } from './supabase'

// The production alias serves the SPA at its root, where the client restores the session.
const emailRedirectTo = 'https://rangkai-scheduler.vercel.app/'
const minimumPasswordLength = 6

function validationMessage(code: string | undefined, status: number | undefined) {
  if (code === 'weak_password') return 'Kata sandi belum memenuhi aturan keamanan. Coba kata sandi yang lebih kuat.'
  if (code === 'email_address_invalid' || code === 'validation_failed') return 'Periksa kembali format email dan kata sandi.'
  if (code === 'signup_disabled') return 'Pendaftaran sedang ditutup.'
  if (status === 429) return 'Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi.'
  return 'Pendaftaran belum berhasil. Coba lagi nanti.'
}

export function SignUpForm({ onBack }: { onBack: () => void }) {
  const submitting = useRef(false)
  const [pending, setPending] = useState(false)
  const [checkEmail, setCheckEmail] = useState(false)
  const [error, setError] = useState('')

  async function signUp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || submitting.current) return
    const form = event.currentTarget
    const fields = new FormData(form)
    const email = String(fields.get('email') ?? '').trim()
    const password = String(fields.get('password') ?? '')

    if (password.length < minimumPasswordLength) {
      setError(`Gunakan minimal ${minimumPasswordLength} karakter untuk kata sandi.`)
      form.querySelector<HTMLInputElement>('[name="password"]')?.focus()
      return
    }
    if (password !== fields.get('confirm_password')) {
      setError('Konfirmasi kata sandi tidak cocok.')
      form.querySelector<HTMLInputElement>('[name="confirm_password"]')?.focus()
      return
    }

    submitting.current = true
    setPending(true)
    setError('')
    try {
      const { data, error: authError } = await supabase.auth.signUp({ email, password, options: { emailRedirectTo } })
      if (authError) {
        if (authError.code === 'user_already_exists' || authError.code === 'email_exists') setCheckEmail(true)
        else setError(validationMessage(authError.code, authError.status))
      } else if (!data.session) {
        setCheckEmail(true)
      }
    } catch {
      setError(validationMessage(undefined, undefined))
    } finally {
      submitting.current = false
      setPending(false)
    }
  }

  return (
    <>
      <h2 id="sign-up-title" className="text-xl font-semibold tracking-tight text-slate-950">Daftar</h2>
      {checkEmail ? (
        <div role="status" className="mt-4 rounded-xl border border-violet-200 bg-violet-50 p-4 text-sm text-violet-950">
          <p className="font-semibold">Cek email untuk tautan konfirmasi</p>
          <p className="mt-1">Jika email masuk, buka tautannya untuk kembali ke Rangkai. Periksa folder spam jika perlu. Kamu juga bisa kembali ke Masuk.</p>
        </div>
      ) : (
        <form onSubmit={signUp} aria-labelledby="sign-up-title" aria-busy={pending} className="mt-5">
          <fieldset disabled={pending} className="space-y-4">
            <legend className="sr-only">Informasi pendaftaran</legend>
            <label className="block text-sm font-medium">
              Email
              <input name="email" type="email" autoComplete="username" required className={inputClass}
                onInvalid={event => event.currentTarget.setCustomValidity('Masukkan alamat email yang valid.')}
                onInput={event => event.currentTarget.setCustomValidity('')} />
            </label>
            <label className="block text-sm font-medium">
              Kata sandi
              <input name="password" type="password" autoComplete="new-password" required className={inputClass} aria-describedby="sign-up-password-hint" />
            </label>
            <p id="sign-up-password-hint" className="text-xs text-slate-600">Minimal {minimumPasswordLength} karakter.</p>
            <label className="block text-sm font-medium">
              Konfirmasi kata sandi
              <input name="confirm_password" type="password" autoComplete="new-password" required className={inputClass} />
            </label>
            {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
            <button type="submit" className={`${primaryButton} w-full`} disabled={pending}>
              {pending ? 'Mendaftar…' : 'Daftar'}
            </button>
          </fieldset>
        </form>
      )}
      <button type="button" onClick={onBack} disabled={pending}
        className="mt-5 rounded-sm text-sm font-semibold text-indigo-800 underline underline-offset-4 disabled:opacity-60">
        Kembali ke Masuk
      </button>
    </>
  )
}
