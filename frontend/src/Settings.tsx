import { useRef, useState } from 'react'
import type { FormEvent } from 'react'
import { inputClass, primaryButton } from './personalStyles'
import { AccountSecurity } from './AccountSecurity'
import { deviceZone, namedZones } from './personalTime'
import type { ThemePreference } from './preferences'

export function ZoneSelect({ zone, onChange, compact = false }: {
  zone: string; onChange: (zone: string) => void; compact?: boolean
}) {
  return <label className={compact
    ? 'min-w-0 text-xs font-semibold text-slate-700 sm:flex sm:items-center sm:gap-2'
    : 'block w-full max-w-xs text-sm font-semibold text-slate-700'}>
    <span className="shrink-0">Zona waktu</span>
    <select value={zone} onChange={event => onChange(event.target.value)}
      className={compact ? `${inputClass} mt-1.5 max-w-full py-1.5 sm:mt-0 sm:w-auto` : inputClass}>
      <option value={deviceZone}>Perangkat · {(namedZones as Record<string, string>)[deviceZone] ?? deviceZone}</option>
      {Object.entries(namedZones).filter(([id]) => id !== deviceZone).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      {zone !== deviceZone && !Object.hasOwn(namedZones, zone) && <option value={zone}>{zone}</option>}
    </select>
  </label>
}

const themes: Record<ThemePreference, string> = { system: 'Sistem', light: 'Terang', dark: 'Gelap' }
const profileSaveErrors: Record<number, string> = {
  401: 'Sesi berakhir. Masuk kembali untuk menyimpan nama tampilan.',
  403: 'Sesi ini tidak memiliki izin untuk mengubah nama tampilan.',
  404: 'Profil akun tidak ditemukan. Muat ulang halaman untuk memeriksa profil.',
  405: 'Server Rangkai belum mendukung perubahan profil. Hubungi pengelola aplikasi.',
  422: 'Nama tampilan harus berisi 1–100 karakter.',
  429: 'Terlalu banyak percobaan. Tunggu sebentar, lalu coba lagi.',
}

function ProfileSettings({ token, displayName, email, onProfileSaved }: {
  token: string; displayName: string; email?: string; onProfileSaved: (displayName: string) => void
}) {
  const [name, setName] = useState(displayName)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(false)
  const pending = useRef(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending.current) return
    const value = name.trim()
    setSaved(false)
    if (!value || Array.from(value).length > 100) {
      setError('Nama tampilan harus berisi 1–100 karakter.')
      return
    }
    setError('')
    pending.current = true
    setSaving(true)
    try {
      const response = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: value }),
      })
      if (!response.ok) {
        setError(profileSaveErrors[response.status] ?? 'Penyimpanan belum terkonfirmasi. Muat ulang untuk memeriksa nama yang tersimpan, atau coba lagi.')
        return
      }
      const profile = await response.json().catch(() => null)
      if (typeof profile?.display_name !== 'string') {
        setError('Server tidak mengirim nama yang tersimpan. Muat ulang untuk memeriksa profil.')
        return
      }
      onProfileSaved(profile.display_name)
      setName(profile.display_name)
      setSaved(true)
    } catch {
      setError('Server Rangkai tidak dapat dihubungi. Periksa koneksi, lalu coba lagi.')
    } finally {
      pending.current = false
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="settings-profile" className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <h2 id="settings-profile" className="text-lg font-semibold text-slate-950">Profil</h2>
      <p className="mt-1 text-sm text-slate-600">Nama tampilan digunakan di ruang Personal dan daftar anggota Tim.</p>
      <form onSubmit={save} aria-busy={saving} className="mt-4 max-w-sm space-y-3">
        <label className="block text-sm font-semibold text-slate-900">
          Nama tampilan
          <input name="display_name" className={inputClass} required maxLength={100} disabled={saving} value={name}
            onChange={event => { setName(event.target.value); setSaved(false); setError('') }} />
        </label>
        <label className="block text-sm font-semibold text-slate-900">
          Email akun
          <input className={`${inputClass} cursor-default bg-slate-50 text-slate-600`} type="email" readOnly value={email ?? ''} />
        </label>
        <button type="submit" className={primaryButton} disabled={saving || name.trim() === displayName}>
          {saving ? 'Menyimpan…' : 'Simpan profil'}
        </button>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        {saved && <p role="status" className="text-sm text-emerald-800">Profil disimpan.</p>}
      </form>
    </section>
  )
}

export function Settings({ zone, onZoneChange, theme, onThemeChange, token, displayName, email, passwordAccountId, onProfileSaved }: {
  zone: string; onZoneChange: (zone: string) => void
  theme: ThemePreference; onThemeChange: (theme: ThemePreference) => void
  token: string; displayName: string; email?: string; passwordAccountId?: string; onProfileSaved: (displayName: string) => void
}) {
  return <div className="max-w-2xl space-y-5">
    <h1 className="text-3xl font-semibold tracking-tight text-slate-950">Pengaturan</h1>
    <ProfileSettings token={token} displayName={displayName} email={email} onProfileSaved={onProfileSaved} />
    {passwordAccountId && email && <AccountSecurity key={passwordAccountId} userId={passwordAccountId} email={email} />}
    <section aria-labelledby="settings-preferences" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
      <div>
        <h2 id="settings-preferences" className="text-lg font-semibold text-slate-950">Zona waktu &amp; tema</h2>
        <p className="mt-1 text-sm text-slate-600">Pilihan zona waktu dan tema disimpan di browser ini.</p>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <ZoneSelect zone={zone} onChange={onZoneChange} />
        <label className="block w-full max-w-xs text-sm font-semibold text-slate-700">
          Tema
          <select className={inputClass} value={theme} onChange={event => onThemeChange(event.target.value as ThemePreference)}>
            {Object.entries(themes).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </div>
    </section>
  </div>
}
