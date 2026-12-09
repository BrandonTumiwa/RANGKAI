import { useEffect, useState } from 'react'
import { PersonalAssistant } from './PersonalAssistant'
import { PersonalCalendar } from './PersonalCalendar'
import { PersonalTasks } from './PersonalTasks'
import { secondaryButton } from './personalStyles'

type WorkspaceProps = {
  token: string
  displayName: string
  email: string | undefined
  onSignOut: () => void
  signingOut: boolean
  signOutError: string
}

const views = [
  { id: 'tugas-personal', label: 'Tugas Personal' },
  { id: 'kalender', label: 'Kalender' },
  { id: 'asisten', label: 'Asisten AI' },
] as const

function activeView() {
  const [path, query] = window.location.hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  return {
    view: views.find(item => path === item.id)?.id ?? 'tugas-personal',
    calendarDate: params.get('date'),
    newTask: params.get('baru') === '1',
  }
}

export function PersonalWorkspace({
  token, displayName, email, onSignOut, signingOut, signOutError,
}: WorkspaceProps) {
  const [{ view, calendarDate, newTask }, setView] = useState(activeView)

  useEffect(() => {
    const updateView = () => setView(activeView())
    window.addEventListener('hashchange', updateView)
    return () => window.removeEventListener('hashchange', updateView)
  }, [])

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
        <aside className="border-b border-slate-200 bg-white px-4 py-3 lg:border-r lg:border-b-0 lg:py-7">
          <nav aria-label="Ruang Personal">
            <p className="mb-3 hidden px-3 text-xs font-semibold tracking-wide text-slate-600 lg:block">RUANG PERSONAL</p>
            <ul className="flex flex-wrap gap-1 lg:flex-col">
              {views.map(item => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    aria-current={view === item.id ? 'page' : undefined}
                    className={`block rounded-lg px-3 py-2.5 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-indigo-600 ${
                      view === item.id ? 'bg-indigo-50 text-indigo-800' : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <main className="min-w-0 px-4 py-7 sm:px-7 lg:px-8 lg:py-9">
          {signOutError && <p role="alert" className="mb-4 text-sm text-rose-700">{signOutError}</p>}
          {view === 'kalender' && <PersonalCalendar key={calendarDate} token={token} initialDate={calendarDate} />}
          {view === 'tugas-personal' && <PersonalTasks key={String(newTask)} token={token} createOnOpen={newTask} />}
          {view === 'asisten' && <PersonalAssistant token={token} />}
        </main>
      </div>
    </div>
  )
}
