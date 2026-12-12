import type { Session } from '@supabase/supabase-js'
import { useEffect, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { PersonalWorkspace } from './PersonalWorkspace'
import { useThemePreference } from './preferences'
import type { ThemePreference } from './preferences'
import { inputClass, primaryButton } from './personalStyles'
import { supabase } from './supabase'
import './index.css'

const buttonClass = `${primaryButton} w-full`

type Profile = { display_name: string }

function AccountCard({ children }: { children: ReactNode }) {
  return (
    <main className="rangkai-workspace grid min-h-screen place-items-center bg-slate-50 px-5 py-10 text-slate-900">
      <section className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-xl sm:p-9">
        <h1 className="text-4xl font-semibold tracking-tight">Rangkai</h1>
        {children}
      </section>
    </main>
  )
}

function AccountProfile({
  session,
  theme,
  onThemeChange,
  onSignOut,
  signingOut,
  signOutError,
}: {
  session: Session
  theme: ThemePreference
  onThemeChange: (theme: ThemePreference) => void
  onSignOut: () => void
  signingOut: boolean
  signOutError: string
}) {
  const token = session.access_token
  const [profile, setProfile] = useState<Profile | null>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  useEffect(() => {
    const controller = new AbortController()

    async function loadProfile() {
      try {
        const response = await fetch('/api/profile', {
          headers: { Authorization: `Bearer ${token}` },
          signal: controller.signal,
          cache: 'no-store',
        })
        if (!response.ok) throw new Error('Profile request failed')
        const result: Profile | null = await response.json()
        if (!controller.signal.aborted) {
          setProfile(current => current ?? result)
          setLoadFailed(false)
        }
      } catch {
        if (!controller.signal.aborted) setLoadFailed(true)
      }
    }

    void loadProfile()
    return () => controller.abort()
  }, [token, attempt])

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (saving) return

    const displayName = String(new FormData(event.currentTarget).get('display_name')).trim()
    if (!displayName || Array.from(displayName).length > 100) {
      setSaveError('Nama tampilan harus berisi 1–100 karakter.')
      return
    }

    setSaving(true)
    setSaveError('')
    const headers = { Authorization: `Bearer ${token}` }
    try {
      let response = await fetch('/api/profile', {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: displayName }),
      })
      if (response.status === 409) {
        response = await fetch('/api/profile', { headers, cache: 'no-store' })
      }
      if (!response.ok) throw new Error('Profile write failed')
      const saved: Profile | null = await response.json()
      if (!saved) throw new Error('Profile missing')
      setProfile(saved)
    } catch {
      setSaveError('Gagal menyimpan nama tampilan. Silakan coba lagi.')
    } finally {
      setSaving(false)
    }
  }

  if (profile) {
    return (
      <PersonalWorkspace
        key={session.user.id}
        token={token}
        userId={session.user.id}
        theme={theme}
        onThemeChange={onThemeChange}
        displayName={profile.display_name}
        onProfileSaved={displayName => setProfile({ display_name: displayName })}
        email={session.user.email}
        passwordAccountId={session.user.app_metadata.provider === 'email' ||
          session.user.identities?.some(identity => identity.provider === 'email') ? session.user.id : undefined}
        onSignOut={onSignOut}
        signingOut={signingOut}
        signOutError={signOutError}
      />
    )
  }

  return (
    <AccountCard>
      <div className="mt-7 space-y-5">
        <div>
          <h2 className="text-lg font-semibold">Akun aktif</h2>
          <p className="mt-1 break-all text-sm text-slate-600">{session.user.email}</p>
        </div>
        {loadFailed && profile === undefined ? (
          <div className="space-y-2">
            <p role="alert" className="text-sm text-rose-700">Gagal memuat profil.</p>
            <button
              type="button"
              className="text-sm font-semibold text-indigo-800 underline"
              onClick={() => {
                setLoadFailed(false)
                setAttempt(current => current + 1)
              }}
            >
              Coba lagi
            </button>
          </div>
        ) : profile === undefined ? (
          <p role="status" className="text-sm text-slate-600">Memuat profil…</p>
        ) : (
          <form className="space-y-3" onSubmit={saveProfile} aria-busy={saving}>
            <label className="block text-sm font-medium">
              Nama tampilan
              <input name="display_name" autoComplete="nickname" required className={inputClass} />
            </label>
            <button type="submit" className={buttonClass} disabled={saving}>
              {saving ? 'Menyimpan…' : 'Simpan'}
            </button>
            {saveError && <p role="alert" className="text-sm text-rose-700">{saveError}</p>}
          </form>
        )}
        <button type="button" className={buttonClass} onClick={onSignOut} disabled={signingOut}>
          {signingOut ? 'Sedang keluar…' : 'Keluar'}
        </button>
      </div>
      {signOutError && <p role="alert" className="mt-4 text-sm text-rose-700">{signOutError}</p>}
    </AccountCard>
  )
}

function App() {
  const [theme, changeTheme] = useThemePreference()
  const [session, setSession] = useState<Session | null>()
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!supabase) return

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession)
    })

    return () => subscription.unsubscribe()
  }, [])

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || pending) return

    const fields = new FormData(event.currentTarget)
    const email = String(fields.get('email')).trim()
    const password = String(fields.get('password'))

    setError('')
    setPending(true)
    try {
      const { error: authError } = await supabase.auth.signInWithPassword({ email, password })
      if (authError?.code === 'invalid_credentials') {
        setError('Email atau kata sandi salah.')
      } else if (authError) {
        setError('Gagal masuk. Silakan coba lagi.')
      }
    } catch {
      setError('Gagal masuk. Silakan coba lagi.')
    } finally {
      setPending(false)
    }
  }

  async function signOut() {
    if (!supabase || pending) return

    setError('')
    setPending(true)
    try {
      const { error: authError } = await supabase.auth.signOut({ scope: 'local' })
      if (authError) setError('Gagal keluar. Silakan coba lagi.')
    } catch {
      setError('Gagal keluar. Silakan coba lagi.')
    } finally {
      setPending(false)
    }
  }

  if (session) {
    return (
      <AccountProfile
        key={session.user.id}
        session={session}
        theme={theme}
        onThemeChange={changeTheme}
        onSignOut={signOut}
        signingOut={pending}
        signOutError={error}
      />
    )
  }

  return (
    <AccountCard>
      {!supabase ? (
        <p role="alert" className="mt-4 text-sm text-amber-900">
          Lengkapi URL dan publishable key Supabase di frontend/.env.local.
        </p>
      ) : session === undefined ? (
        <p role="status" className="mt-4 text-sm text-slate-600">Memeriksa sesi…</p>
      ) : (
        <form className="mt-7 space-y-5" onSubmit={signIn} aria-busy={pending}>
          <h2 className="text-lg font-semibold">Masuk</h2>
          <label className="block text-sm font-medium">
            Email
            <input name="email" type="email" autoComplete="username" required className={inputClass} />
          </label>
          <label className="block text-sm font-medium">
            Kata sandi
            <input name="password" type="password" autoComplete="current-password" required className={inputClass} />
          </label>
          <button type="submit" className={buttonClass} disabled={pending}>
            {pending ? 'Sedang masuk…' : 'Masuk'}
          </button>
        </form>
      )}
      {error && <p role="alert" className="mt-4 text-sm text-rose-700">{error}</p>}
    </AccountCard>
  )
}

createRoot(document.getElementById('root')!).render(<App />)
