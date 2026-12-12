import { lazy, Suspense, useEffect, useState } from 'react'
import { PersonalAssistant } from './PersonalAssistant'
import { PersonalCalendar } from './PersonalCalendar'
import { PersonalTasks } from './PersonalTasks'
import { Today } from './Today'
import { TeamNotifications } from './TeamNotifications'
import { priorities, secondaryButton } from './personalStyles'
import type { Priority } from './personalStyles'
import { preferredZone, rememberZone } from './personalTime'
import { Settings } from './Settings'
import type { ThemePreference } from './preferences'

type WorkspaceProps = {
  token: string
  userId: string
  displayName: string
  email: string | undefined
  passwordAccountId?: string
  theme: ThemePreference
  onThemeChange: (theme: ThemePreference) => void
  onProfileSaved: (displayName: string) => void
  onSignOut: () => void
  signingOut: boolean
  signOutError: string
}

const views = [
  { id: 'hari-ini', label: 'Hari Ini' },
  { id: 'tugas-personal', label: 'Tugas Personal' },
  { id: 'kalender', label: 'Kalender' },
  { id: 'asisten', label: 'Asisten AI' },
  { id: 'tim', label: 'Tim' },
  { id: 'pengaturan', label: 'Pengaturan' },
  { id: 'bantuan', label: 'Bantuan' },
] as const
const TeamWorkspace = lazy(() => import('./TeamWorkspace'))
const HelpPage = lazy(() => import('./HelpPage'))

function activeView() {
  const [path, query] = window.location.hash.slice(1).split('?')
  const params = new URLSearchParams(query)
  const teamId = params.get('tim')
  const linkedTask = params.get('tugas')
  const sourceId = params.get('usulan')
  const title = (params.get('judul') ?? '').trim()
  const duration = Number(params.get('menit'))
  const priority = params.get('prioritas') ?? ''
  const newTask = params.get('baru') === '1'
  const startsAt = params.get('mulai') ?? ''
  const endsAt = params.get('selesai') ?? ''
  const start = Date.parse(startsAt)
  const end = Date.parse(endsAt)
  const hasOffset = (value: string) => /T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
  const slot = hasOffset(startsAt) && hasOffset(endsAt) && start < end
    ? { starts_at: startsAt, ends_at: endsAt }
    : undefined
  return {
    view: views.find(item => path === item.id)?.id ?? 'hari-ini',
    helpTopic: params.get('topik'),
    calendarDate: params.get('date'),
    newTask,
    prefill: newTask && title.length > 0 && title.length <= 200 && Number.isInteger(duration) &&
      duration > 0 && duration <= 2147483647
      ? { title, duration, priority: Object.hasOwn(priorities, priority) ? priority as Priority : 'medium' as const, slot }
      : undefined,
    taskId: params.get('task'),
    searchTask: params.get('aksi') === 'cari',
    teamTaskLink: path === 'tim' && teamId && linkedTask ? { teamId, taskId: linkedTask, sourceId: sourceId ?? undefined } : undefined,
  }
}

export function PersonalWorkspace({
  token, userId, displayName, email, passwordAccountId, theme, onThemeChange, onProfileSaved, onSignOut, signingOut, signOutError,
}: WorkspaceProps) {
  const [zone, setZone] = useState(preferredZone)
  const [{ view, helpTopic, calendarDate, newTask, prefill, taskId, searchTask, teamTaskLink }, setView] = useState(activeView)
  const [teamVisited, setTeamVisited] = useState(() => view === 'tim')

  useEffect(() => {
    const updateView = () => {
      const next = activeView()
      setView(next)
      if (next.view === 'tim') setTeamVisited(true)
    }
    window.addEventListener('hashchange', updateView)
    return () => window.removeEventListener('hashchange', updateView)
  }, [])

  function changeZone(value: string) {
    setZone(value)
    rememberZone(value)
  }

  return (
    <div className="rangkai-workspace min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-7">
          <a href="#hari-ini" className="flex items-center gap-3 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600">
            <span aria-hidden="true" className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-indigo-600 to-violet-600 text-sm font-bold text-white shadow-xs">R</span>
            <span className="text-lg font-bold tracking-tight text-slate-950">Rangkai</span>
          </a>
          <div className="flex min-w-0 flex-wrap items-center gap-3 sm:gap-4">
            <div className="min-w-0 max-w-44 sm:max-w-64">
              <p className="truncate text-sm font-semibold" title={displayName}>{displayName}</p>
              <p className="truncate text-xs text-slate-600" title={email}>{email}</p>
            </div>
            <TeamNotifications token={token} zone={zone} onRepeatLink={() => setView(activeView())} />
            <button type="button" onClick={onSignOut} disabled={signingOut} className={secondaryButton}>
              {signingOut ? 'Sedang keluar…' : 'Keluar'}
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto max-w-[1440px] lg:grid lg:min-h-[calc(100vh-73px)] lg:grid-cols-[12rem_minmax(0,1fr)]">
        <aside className="border-b border-slate-200 bg-white px-4 py-3 lg:border-r lg:border-b-0 lg:py-7">
          <nav aria-label="Ruang kerja">
            <p className="mb-3 hidden px-3 text-xs font-semibold tracking-wide text-slate-600 lg:block">RUANG KERJA</p>
            <ul className="flex flex-wrap gap-1 lg:flex-col">
              {views.map(item => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    aria-current={view === item.id ? 'page' : undefined}
                    className={`flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-indigo-600 ${
                      view === item.id
                        ? 'bg-indigo-50 text-indigo-900 ring-1 ring-inset ring-indigo-200'
                        : 'text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    <span
                      aria-hidden="true"
                      className={`size-1.5 shrink-0 rounded-full ${view === item.id ? 'bg-violet-600' : 'bg-transparent'}`}
                    />
                    <span>{item.label}</span>
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </aside>

        <main className="min-w-0 px-4 py-7 sm:px-7 lg:px-8 lg:py-9">
          {signOutError && <p role="alert" className="mb-4 text-sm text-rose-700">{signOutError}</p>}
          {view === 'pengaturan' && <Settings zone={zone} onZoneChange={changeZone} theme={theme} onThemeChange={onThemeChange}
            token={token} displayName={displayName} email={email} passwordAccountId={passwordAccountId} onProfileSaved={onProfileSaved} />}
          {view === 'bantuan' && <Suspense fallback={<p role="status">Memuat bantuan…</p>}>
            <HelpPage topic={helpTopic} />
          </Suspense>}
          {view === 'kalender' && <PersonalCalendar key={String(calendarDate) + zone} token={token} zone={zone} initialDate={calendarDate} />}
          {view === 'tugas-personal' && <PersonalTasks key={JSON.stringify([newTask, prefill, taskId, searchTask, zone])}
            token={token} zone={zone} createOnOpen={newTask} initialPrefill={prefill} initialTask={taskId} searchOnOpen={searchTask} />}
          {teamVisited && <div hidden={view !== 'tim'}>
            <Suspense fallback={<p role="status">Memuat ruang Tim…</p>}>
              <TeamWorkspace token={token} userId={userId} zone={zone} active={view === 'tim'} taskLink={teamTaskLink}
                onClearTaskLink={() => {
                  if (!teamTaskLink) return
                  window.history.replaceState(window.history.state, '', '#tim')
                  setView(activeView())
                }} />
            </Suspense>
          </div>}
          <div className={view === 'hari-ini' ? 'grid min-w-0 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(23rem,28rem)] xl:gap-6' : undefined}>
            {view === 'hari-ini' && <Today token={token} zone={zone} />}
            <div className="min-w-0" hidden={view !== 'asisten' && view !== 'hari-ini'}>
              <PersonalAssistant token={token} zone={zone} embedded={view === 'hari-ini'} />
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
