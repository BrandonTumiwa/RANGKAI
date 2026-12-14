import { useEffect, useRef, useState } from 'react'
import type { FormEvent } from 'react'
import DateTimeField from './DateTimeField'
import { formatDuration, formatInstant, formInstant, localDate, mondayOf, zoneLabel } from './personalTime'
import { initials, inputClass, primaryButton, priorities, secondaryButton } from './personalStyles'
import type { Priority } from './personalStyles'
import { SessionTime } from './ScheduleResult'
import { TeamCalendar } from './TeamCalendar'
import { ProjectNote, TeamCancelledBadge, TeamTaskProgress, TeamWorkStatusBadge } from './TeamProgress'
import type { ChecklistItem, TeamWrite, WorkStatus } from './TeamProgress'
import { ReplacementSearch, UnavailabilityForm, needsReschedule, rescheduleBadge } from './TeamRescheduling'
import type { RangeReport, TeamRequest, Unavailability } from './TeamRescheduling'
import { TeamTaskActions, TeamTaskDialog } from './TeamTaskManagement'
import type { TaskAction, TaskText } from './TeamTaskManagement'
import { canRequestDeadline, TeamDeadlineRequests } from './TeamDeadlineRequests'
import type { DeadlineRequest } from './TeamDeadlineRequests'
import type { TeamTaskLink } from './TeamNotifications'
import { teamRequest, TeamRequestError } from './teamRequest'

type Role = 'leader' | 'member'
type Summary = { id: string; name: string; role: Role }
type Slot = { starts_at: string; ends_at: string }
type Status = 'pending' | 'approved' | 'rejected' | 'conflict' | 'cancelled'
type Proposal = Slot & { id: string; old_starts_at: string | null; old_ends_at: string | null; status: Status; decided_at: string | null; decided_by: string | null }
export type TeamTask = { id: string; assignee_id: string; title: string; description: string; duration_minutes: number | null; due_at: string; priority: Priority; slot: Slot | null; proposals: Proposal[]; deadline_requests: DeadlineRequest[]; work_status: WorkStatus; checklist: ChecklistItem[]; unavailability: Unavailability | null; schedule_version: number; cancelled_at: string | null }
type Team = Summary & { user_id: string; invite_code: string | null; members: Summary[]; tasks: TeamTask[]; project_note: string; range_reports: RangeReport[] }
type Admission = 'create' | 'join'
const tabs = ['Ringkasan', 'Tugas', 'Jadwal', 'Anggota'] as const
type Tab = typeof tabs[number]
export type TaskDestination = 'detail' | 'proposal' | 'replacement' | 'review' | 'deadline'
type Filters = { scope: 'mine' | 'all'; member: string; scheduleMember: string; pending: boolean; activeOnly: boolean; cancelled?: boolean }
const labels: Record<Status, string> = { pending: 'Menunggu persetujuan', approved: 'Disetujui', rejected: 'Ditolak', conflict: 'Bentrok', cancelled: 'Dibatalkan' }
const taskNoticeLabels: Record<TaskAction, string> = { edit: 'diperbarui', delete: 'dihapus', cancel: 'dibatalkan' }
const card = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5'
const memberOrder = new Intl.Collator('id')
const assignmentTimeout = 20_000
const assignmentRetryMessage = 'Hasil penyimpanan belum bisa dipastikan. Pilih Tugaskan lagi dengan isian yang sama agar percobaan ini tidak membuat tugas ganda.'

function needsProposal(task: TeamTask) {
  return !task.cancelled_at && task.duration_minutes !== null && task.work_status !== 'done' && !task.proposals.some(proposal => proposal.status === 'pending')
    && (task.unavailability || !task.slot || needsRetry(task))
}

function needsRetry(task: TeamTask) {
  return task.proposals[0]?.status === 'conflict' || task.proposals[0]?.status === 'rejected'
}

function proposalAction(task: TeamTask) {
  if (needsRetry(task)) return 'Ajukan ulang'
  if (task.unavailability) return 'Ajukan jadwal pengganti'
  return task.slot ? 'Usulkan jadwal lain' : 'Ajukan jadwal'
}

function TeamProposalForm({ duration, due, zone, busy, onSend }: {
  duration: number; due: string; zone: string; busy: boolean
  onSend: (slot: Slot, reportError: (message: string) => void) => Promise<boolean>
}) {
  const locked = useRef(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || busy) return
    setError('')
    const start = formInstant(new FormData(event.currentTarget), 'start', zone)
    if (!start) { setError('Pilih tanggal dan jam mulai yang valid di zona aktif.'); return }
    const end = Date.parse(start) + duration * 60_000
    if (end > Date.parse(due)) { setError('Sesi harus selesai paling lambat pada deadline.'); return }
    locked.current = true
    setSending(true)
    try {
      await onSend({ starts_at: start, ends_at: new Date(end).toISOString() }, setError)
    } finally {
      locked.current = false
      setSending(false)
    }
  }

  return <form className="mt-3 max-w-sm space-y-2" onSubmit={event => void submit(event)}>
    <fieldset className="space-y-2" disabled={sending}>
      <DateTimeField name="start" label={`Mulai usulan (${zoneLabel(zone)})`} zone={zone} />
      <button className={primaryButton} disabled={busy || sending}>{sending ? 'Mengirim…' : 'Kirim usulan'}</button>
    </fieldset>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-rose-900">{error}</p>}
  </form>
}

function AdmissionDialog({ mode, busy, error, onClose, onSubmit }: {
  mode: Admission; busy: boolean; error: string; onClose: () => void; onSubmit: (event: FormEvent<HTMLFormElement>) => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { if (element?.open) element.close() }
  }, [])

  return <dialog ref={dialog} onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
    aria-labelledby="team-admission-heading" className="m-auto w-[calc(100%-2rem)] max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-xl backdrop:bg-slate-950/40">
    <form onSubmit={onSubmit} className="space-y-4">
      <h2 id="team-admission-heading" className="text-xl font-semibold">{mode === 'create' ? 'Buat tim' : 'Gabung tim'}</h2>
      {mode === 'create'
        ? <label className="block text-sm font-semibold">Nama tim<input name="name" required maxLength={100} className={inputClass} autoFocus /></label>
        : <label className="block text-sm font-semibold">Kode tim<input name="code" required minLength={12} maxLength={12} pattern="[0-9A-Fa-f]{12}" className={inputClass} autoFocus /></label>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      <div className="flex flex-wrap justify-end gap-2">
        <button type="button" disabled={busy} className={secondaryButton} onClick={onClose}>Batal</button>
        <button className={primaryButton} disabled={busy}>{mode === 'create' ? 'Buat tim' : 'Gabung tim'}</button>
      </div>
    </form>
  </dialog>
}

function MemberFilter({ members, selected, onChange }: { members: Summary[]; selected: string; onChange: (value: string) => void }) {
  return <label className="block w-full max-w-xs text-sm font-semibold">Filter anggota
    <select className={inputClass} value={selected} onChange={event => onChange(event.target.value)}>
      <option value="">Semua anggota</option>
      {members.map(member => <option key={member.id} value={member.id}>{member.name}</option>)}
    </select>
  </label>
}

export default function TeamWorkspace({ token, userId, zone, active, taskLink, onClearTaskLink }: {
  token: string; userId: string; zone: string; active: boolean; taskLink?: TeamTaskLink; onClearTaskLink: () => void
}) {
  const [teams, setTeams] = useState<Summary[]>()
  const [selected, setSelected] = useState('')
  const [team, setTeam] = useState<Team>()
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [tab, setTab] = useState<Tab>('Ringkasan')
  const [admission, setAdmission] = useState<Admission>()
  const [filters, setFilters] = useState<Record<string, Filters>>({})
  const [weeks, setWeeks] = useState<Record<string, string>>({})
  const [focusTask, setFocusTask] = useState<{ id: string; target: TaskDestination; sourceId?: string }>()
  const [teamsForLink, setTeamsForLink] = useState<TeamTaskLink>()
  const [detailForLink, setDetailForLink] = useState<TeamTaskLink>()
  const openedLink = useRef<TeamTaskLink>(undefined)
  const [focusReport, setFocusReport] = useState<string>()
  const [completion, setCompletion] = useState<{ teamId: string; title: string; source: Element | null }>()
  const [assigning, setAssigning] = useState(false)
  const [needsCalendar, setNeedsCalendar] = useState(false)
  const [assignmentFormVersion, setAssignmentFormVersion] = useState(0)
  const [assignmentErrors, setAssignmentErrors] = useState<Record<string, string>>({})
  const [createdTask, setCreatedTask] = useState<{ teamId: string; id: string; title: string }>()
  const [taskManagement, setTaskManagement] = useState<{ teamId: string; task: TeamTask; action: TaskAction }>()
  const [taskNotice, setTaskNotice] = useState<{ teamId: string; title: string; action: TaskAction }>()
  const assignmentLock = useRef(false)
  const submissions = useRef(new Map<string, { payload: string; requestId: string }>())
  const assignmentDraft = useRef<{ teamId: string; payload: string; requestId: string } | undefined>(undefined)
  const assignmentNotice = useRef<HTMLParagraphElement>(null)
  const managementNotice = useRef<HTMLParagraphElement>(null)
  const menu = useRef<HTMLDetailsElement>(null)
  const menuTrigger = useRef<HTMLElement>(null)
  const admissionTrigger = useRef<HTMLElement | null>(null)
  const completionNotice = useRef<HTMLParagraphElement>(null)
  const noticeView = useRef(0)
  const activeTeamKey = `rangkai.active-team.${userId}`
  const assignmentError = assignmentErrors[selected] ?? ''
  const setAssignmentError = (message: string) => setAssignmentErrors(previous => ({ ...previous, [selected]: message }))

  useEffect(() => {
    noticeView.current += 1
    setCreatedTask(undefined)
    setTaskNotice(undefined)
    setCompletion(undefined)
  }, [selected, tab])

  useEffect(() => {
    if (teams === undefined) return
    try {
      if (selected) localStorage.setItem(activeTeamKey, selected)
      else localStorage.removeItem(activeTeamKey)
    } catch { /* The current selection still works in this tab. */ }
  }, [activeTeamKey, selected, teams])

  useEffect(() => {
    if (!active) return
    function refreshVisible() {
      if (document.visibilityState === 'visible') {
        setError('')
        setRevision(value => value + 1)
      }
    }
    window.addEventListener('focus', refreshVisible)
    document.addEventListener('visibilitychange', refreshVisible)
    return () => {
      window.removeEventListener('focus', refreshVisible)
      document.removeEventListener('visibilitychange', refreshVisible)
    }
  }, [active])

  useEffect(() => {
    if (!active) return
    const controller = new AbortController()
    void teamRequest<Summary[]>('', token, undefined, controller.signal).then(items => {
      if (controller.signal.aborted) return
      setTeams(items)
      setTeamsForLink(taskLink)
      let remembered = ''
      try { remembered = localStorage.getItem(activeTeamKey) ?? '' } catch { /* Use the available team list. */ }
      const linked = taskLink !== openedLink.current ? taskLink?.teamId : undefined
      setSelected(current => [linked, current, remembered].find(id => id && items.some(item => item.id === id))
        ?? items[0]?.id ?? '')
    }).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [token, revision, active, taskLink, activeTeamKey])

  useEffect(() => {
    if (!active || !selected) return
    const controller = new AbortController()
    void teamRequest<Team>(`/${selected}`, token, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) {
        setTeam(data)
        setDetailForLink(taskLink)
      }
    }).catch(error => { if (!controller.signal.aborted) setError(error.message) })
    return () => controller.abort()
  }, [token, selected, revision, active, taskLink])

  const current = team?.id === selected ? team : undefined
  const linkedTaskMissing = taskLink && current?.id === taskLink.teamId && detailForLink === taskLink
    && !current.tasks.some(task => task.id === taskLink.taskId)
  const reload = () => setRevision(value => value + 1)
  const nameOf = (id: string) => current?.members.find(member => member.id === id)?.name ?? 'Anggota'
  const orderedMembers = [...(current?.members ?? [])].sort((a, b) =>
    Number(b.role === 'leader') - Number(a.role === 'leader') || memberOrder.compare(a.name, b.name))
  const assignees = orderedMembers.filter(person => person.role === 'member')
  const workloads = new Map<string, { count: number; minutes: number; unestimated: number }>()
  for (const task of current?.tasks ?? []) {
    if (task.work_status === 'done' || task.cancelled_at) continue
    const workload = workloads.get(task.assignee_id) ?? { count: 0, minutes: 0, unestimated: 0 }
    workload.count += 1
    workload.minutes += task.duration_minutes ?? 0
    if (task.duration_minutes === null) workload.unestimated += 1
    workloads.set(task.assignee_id, workload)
  }
  const defaults: Filters = { scope: current?.role === 'member' ? 'mine' : 'all', member: '', scheduleMember: '', pending: false, activeOnly: false }
  const viewFilters = filters[selected] ?? defaults
  const member = current?.members.some(person => person.id === viewFilters.member) ? viewFilters.member : ''
  const scheduleMember = current?.members.some(person => person.id === viewFilters.scheduleMember) ? viewFilters.scheduleMember : ''
  const week = weeks[`${selected}:${zone}`] ?? mondayOf(localDate(Date.now(), zone))
  const pendingTasks = current?.tasks.filter(task => !task.cancelled_at && task.proposals.some(proposal => proposal.status === 'pending')) ?? []
  const pendingCount = pendingTasks.length
  const cancelledCount = current?.tasks.filter(task => task.cancelled_at).length ?? 0
  const visibleTasks = current?.tasks.filter(task => (viewFilters.scope === 'all' || task.assignee_id === current.user_id)
    && (!member || task.assignee_id === member)
    && (Boolean(viewFilters.cancelled) === Boolean(task.cancelled_at))
    && (!viewFilters.activeOnly || task.work_status !== 'done')
    && (!viewFilters.pending || task.proposals.some(proposal => proposal.status === 'pending'))) ?? []
  const proposalsToSubmit = current?.tasks.filter(task => task.assignee_id === current.user_id && needsProposal(task)) ?? []
  const deadlineTasks = current?.tasks.filter(task => !task.cancelled_at && task.duration_minutes === null
    && (current.role === 'leader' || task.assignee_id === current.user_id)) ?? []
  const deadlineQueue = current?.role === 'leader' ? deadlineTasks.flatMap(task => {
    const request = canRequestDeadline(task) && task.deadline_requests.find(item => item.status === 'pending')
    return request ? [{ task, request }] : []
  }) : []
  const reportGroups = new Map<string, { report: Unavailability; reporterId: string; tasks: TeamTask[]; pending: RangeReport['pending_impacts'] }>()
  for (const report of current?.range_reports ?? []) {
    const pending = report.pending_impacts.filter(item => !current?.tasks.find(task => task.id === item.task_id)?.cancelled_at)
    reportGroups.set(report.report_id, { report, reporterId: report.reporter_id, tasks: [], pending })
  }
  for (const task of current?.tasks ?? []) {
    if (!task.unavailability || task.cancelled_at) continue
    if (current?.role !== 'leader' && task.assignee_id !== current?.user_id) continue
    const id = task.unavailability.report_id
    const group = reportGroups.get(id)
    if (group) group.tasks.push(task)
    else reportGroups.set(id, { report: task.unavailability, reporterId: task.assignee_id, tasks: [task], pending: [] })
  }
  const request: TeamRequest = (path, body) => teamRequest(`/${selected}${path}`, token, body)

  async function submitProposal<T>(path: string, body: object) {
    const payload = JSON.stringify(body)
    const previous = submissions.current.get(path)
    const attempt = previous?.payload === payload ? previous : { payload, requestId: crypto.randomUUID() }
    submissions.current.set(path, attempt)
    const result = await teamRequest<T>(`/${selected}${path}`, token, { ...body, request_id: attempt.requestId })
    if (submissions.current.get(path) === attempt) submissions.current.delete(path)
    return result
  }

  useEffect(() => {
    if (!taskLink) {
      openedLink.current = undefined
      return
    }
    if (!active || openedLink.current === taskLink || teamsForLink !== taskLink || !teams) return
    if (!teams.some(item => item.id === taskLink.teamId)) {
      openedLink.current = taskLink
      setError('Tim dari notifikasi ini tidak lagi tersedia.')
      return
    }
    if (selected !== taskLink.teamId) {
      setError('')
      setSelected(taskLink.teamId)
      return
    }
    if (!current || detailForLink !== taskLink) return
    openedLink.current = taskLink
    const task = current.tasks.find(item => item.id === taskLink.taskId)
    if (!task) return
    const pendingSchedule = task.proposals.some(item => item.id === taskLink.sourceId && item.status === 'pending')
    const pendingDeadline = task.deadline_requests.some(item => item.id === taskLink.sourceId && item.status === 'pending')
    setError('')
    setFilters(previous => ({ ...previous, [selected]: {
      scope: 'all', member: '', pending: false, activeOnly: false, cancelled: Boolean(task.cancelled_at),
      scheduleMember: previous[selected]?.scheduleMember ?? '',
    } }))
    setTab('Tugas')
    setFocusTask({ id: task.id, target: pendingSchedule ? 'review' : pendingDeadline ? 'deadline' : 'detail', sourceId: taskLink.sourceId })
  }, [active, taskLink, teamsForLink, teams, selected, current, detailForLink])

  useEffect(() => {
    if (tab !== 'Tugas' || !focusTask) return
    const entry = document.getElementById(`team-task-${focusTask.id}`)
    if (focusTask.target === 'detail' && focusTask.sourceId) {
      const history = Array.from(entry?.querySelectorAll<HTMLElement>('[data-team-history-id]') ?? [])
        .find(row => row.dataset.teamHistoryId === focusTask.sourceId)
      const historyPanel = history?.closest<HTMLDetailsElement>('details')
      if (history && historyPanel) {
        historyPanel.open = true
        history.focus()
        history.scrollIntoView({ block: 'nearest' })
        setFocusTask(undefined)
        return
      }
    }
    const selectors = { detail: '[data-task-detail]', proposal: '[data-task-proposal]', replacement: '[data-task-replacement]' }
    const detail = focusTask.target !== 'review' && focusTask.target !== 'deadline'
      ? entry?.querySelector<HTMLDetailsElement>(selectors[focusTask.target]) : undefined
    if (detail) {
      const parent = detail.parentElement?.closest<HTMLDetailsElement>('[data-task-detail]')
      if (parent) parent.open = true
      detail.open = true
    }
    if (focusTask.target === 'review') {
      const disclosure = entry?.querySelector<HTMLDetailsElement>('[data-review-disclosure]')
      if (disclosure) disclosure.open = true
    }
    const destination = focusTask.target === 'deadline' ? entry?.querySelector<HTMLElement>('[data-deadline-review]') ?? entry
      : focusTask.target === 'review' ? entry?.querySelector<HTMLElement>('[data-task-review]') ?? entry
      : focusTask.target === 'detail' ? entry : detail?.querySelector('summary') ?? entry
    destination?.focus()
    destination?.scrollIntoView({ block: 'nearest' })
    setFocusTask(undefined)
  }, [tab, focusTask])

  useEffect(() => {
    if (tab !== 'Ringkasan' || !focusReport) return
    const group = document.getElementById(`team-report-${focusReport}`)
    const plan = group?.querySelector<HTMLDetailsElement>('[data-shared-plan]')
    if (plan) plan.open = true
    const destination = plan?.querySelector('summary') ?? group
    destination?.focus()
    destination?.scrollIntoView({ block: 'nearest' })
    setFocusReport(undefined)
  }, [tab, focusReport])

  useEffect(() => {
    if (!completion?.source || completion.teamId !== selected || tab !== 'Tugas' || !active) return
    if (document.activeElement === completion.source || document.activeElement === document.body) {
      completionNotice.current?.focus()
    }
  }, [completion, selected, tab, active])

  useEffect(() => {
    if (createdTask?.teamId === selected && tab === 'Tugas' && active && document.activeElement === document.body) {
      assignmentNotice.current?.focus()
    }
  }, [createdTask, selected, tab, active])

  useEffect(() => {
    if (!taskManagement && taskNotice?.teamId === selected && taskNotice.action !== 'edit' && tab === 'Tugas' && active) {
      managementNotice.current?.focus()
    }
  }, [taskManagement, taskNotice, selected, tab, active])

  function updateFilters(change: Partial<Filters>) {
    setFilters(previous => ({ ...previous, [selected]: { ...(previous[selected] ?? defaults), ...change } }))
  }

  function openTask(taskId: string, target: TaskDestination = 'detail') {
    const cancelled = Boolean(current?.tasks.find(task => task.id === taskId)?.cancelled_at)
    updateFilters({ scope: target === 'proposal' || target === 'replacement' ? 'mine' : 'all', member: '', pending: false, activeOnly: false, cancelled })
    setTab('Tugas')
    setFocusTask({ id: taskId, target })
  }

  function openAdmission(mode: Admission) {
    if (menu.current?.open) {
      menu.current.open = false
      menuTrigger.current?.focus()
    }
    admissionTrigger.current = menuTrigger.current ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null)
    setError('')
    setAdmission(mode)
  }

  function closeAdmission() {
    setError('')
    setAdmission(undefined)
    const trigger = admissionTrigger.current
    admissionTrigger.current = null
    requestAnimationFrame(() => trigger?.focus())
  }

  async function act(run: () => Promise<unknown>, reportError: (message: string) => void = setError) {
    if (busy) return false
    setBusy(true)
    setError('')
    try {
      await run()
      reload()
      return true
    } catch (error) {
      reportError(error instanceof Error ? error.message : 'Permintaan Tim gagal.')
      return false
    } finally {
      setBusy(false)
    }
  }

  const write: TeamWrite = (path, data, reportError) => act(() => teamRequest(path, token, data), reportError)

  function updateTask(taskId: string, update: (task: TeamTask) => TeamTask) {
    setTeam(previous => previous?.id === selected
      ? { ...previous, tasks: previous.tasks.map(task => task.id === taskId ? update(task) : task) }
      : previous)
  }

  function manageTask(task: TeamTask, action: TaskAction) {
    setTaskNotice(undefined)
    setTaskManagement({ teamId: selected, task, action })
  }

  function saveTaskManagement(text: TaskText | undefined, reportError: (message: string) => void) {
    if (!taskManagement || taskManagement.teamId !== selected) return Promise.resolve(false)
    const { task, action } = taskManagement
    const viewAtStart = noticeView.current
    return act(async () => {
      try {
        if (action === 'cancel') {
          const snapshot = await request<Team>(`/tasks/${task.id}/cancel`, {})
          setTeam(snapshot)
        } else await request(`/tasks/${task.id}/${action}`, text ?? {})
      } catch (error) {
        if (error instanceof TeamRequestError && error.status === 409) reload()
        throw error
      }
      if (text) updateTask(task.id, entry => ({ ...entry, ...text }))
      else if (action === 'delete') {
        setTeam(previous => previous?.id === selected
          ? { ...previous, tasks: previous.tasks.filter(entry => entry.id !== task.id) }
          : previous)
        setCreatedTask(previous => previous?.id === task.id ? undefined : previous)
      }
      if (noticeView.current === viewAtStart) setTaskNotice({ teamId: selected, title: text?.title ?? task.title, action })
    }, reportError)
  }

  function setWorkStatus(task: TeamTask, status: WorkStatus, reportError: (message: string) => void) {
    const focused = document.activeElement
    const source = document.getElementById(`team-task-${task.id}`)?.contains(focused) ? focused : null
    const viewAtStart = noticeView.current
    setCompletion(undefined)
    return act(async () => {
      await teamRequest(`/${selected}/tasks/${task.id}/status`, token, { status })
      updateTask(task.id, entry => ({ ...entry, work_status: status }))
      if (status === 'done' && noticeView.current === viewAtStart) setCompletion({ teamId: selected, title: task.title, source })
    }, reportError)
  }

  function toggleChecklist(taskId: string, itemId: string, checked: boolean, reportError: (message: string) => void) {
    return act(async () => {
      await teamRequest(`/${selected}/tasks/${taskId}/checklist/${itemId}`, token, { completed: checked })
      updateTask(taskId, task => ({
        ...task, checklist: task.checklist.map(item => item.id === itemId ? { ...item, completed: checked } : item),
      }))
    }, reportError)
  }

  function admit(event: FormEvent<HTMLFormElement>, join: boolean) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void act(async () => {
      const result = await teamRequest<Team>(join ? '/join' : '', token, join ? { code: data.get('code') } : { name: data.get('name') })
      const { id, name, role } = result
      setTeams(items => [...(items ?? []).filter(item => item.id !== id), { id, name, role }])
      onClearTaskLink()
      setSelected(result.id)
      setTeam(result)
      setTab('Ringkasan')
      setAdmission(undefined)
    })
  }

  async function assign(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (assignmentLock.current || busy) return
    const viewAtStart = noticeView.current
    setAssignmentError('')
    const fields = new FormData(event.currentTarget)
    const due = formInstant(fields, 'due', zone)
    if (!due) { setAssignmentError('Pilih tanggal dan jam deadline yang valid di zona aktif.'); return }
    const duration = fields.has('needsCalendar') ? Number(fields.get('hours')) * 60 + Number(fields.get('minutes')) : null
    if (duration !== null && (!Number.isInteger(duration) || duration < 1 || duration > 2_147_483_647)) {
      setAssignmentError('Durasi sesi harus minimal satu menit.')
      return
    }
    const body = {
      title: String(fields.get('title') ?? '').trim(), duration_minutes: duration, due_at: due,
      assignee_id: String(fields.get('assignee') ?? ''), priority: fields.get('priority') as Priority,
    }
    if (!body.title || !body.assignee_id) { setAssignmentError('Isi judul dan pilih penanggung jawab.'); return }
    const payload = JSON.stringify(body)
    const previous = assignmentDraft.current
    const requestId = previous?.teamId === selected && previous.payload === payload ? previous.requestId : crypto.randomUUID()
    assignmentDraft.current = { teamId: selected, payload, requestId }
    assignmentLock.current = true
    setAssigning(true)
    setCreatedTask(undefined)
    try {
      await act(async () => {
        let id: string
        try {
          id = await teamRequest<string>(`/${selected}/tasks`, token, { ...body, request_id: requestId },
            AbortSignal.timeout(assignmentTimeout))
        } catch (error) {
          if (error instanceof TeamRequestError && error.status < 500) {
            if (error.status === 409) assignmentDraft.current = undefined
            throw error
          }
          throw new Error(assignmentRetryMessage)
        }
        if (id !== requestId) throw new Error(assignmentRetryMessage)
        assignmentDraft.current = undefined
        const task: TeamTask = {
          ...body, id, description: '', slot: null, proposals: [], work_status: 'not_started', checklist: [],
          unavailability: null, schedule_version: 0, cancelled_at: null, deadline_requests: [],
        }
        setTeam(previous => previous?.id === selected && !previous.tasks.some(existing => existing.id === id)
          ? { ...previous, tasks: [...previous.tasks, task] }
          : previous)
        setAssignmentFormVersion(version => version + 1)
        setNeedsCalendar(false)
        if (noticeView.current === viewAtStart) setCreatedTask({ teamId: selected, id, title: task.title })
      }, setAssignmentError)
    } finally {
      assignmentLock.current = false
      setAssigning(false)
    }
  }

  function propose(task: TeamTask, slot: Slot, reportError: (message: string) => void, version = task.schedule_version) {
    return act(async () => {
      const id = await submitProposal<string>(`/tasks/${task.id}/proposals`, {
        starts_at: slot.starts_at, version,
      })
      if (!id) throw new Error('Usulan belum bisa dikonfirmasi. Coba kirim lagi.')
      updateTask(task.id, entry => {
        if (entry.proposals.some(proposal => proposal.id === id || proposal.status === 'pending')) return entry
        const proposal: Proposal = {
          ...slot, id, status: 'pending', decided_at: null, decided_by: null,
          old_starts_at: task.slot?.starts_at ?? null, old_ends_at: task.slot?.ends_at ?? null,
        }
        return { ...entry, proposals: [proposal, ...entry.proposals] }
      })
      setFocusTask({ id: task.id, target: 'review' })
    }, reportError)
  }

  function decide(proposalId: string, approve: boolean) {
    return act(async () => {
      try {
        await request(`/proposals/${proposalId}/decision`, { approve })
      } catch (error) {
        if (error instanceof TeamRequestError && error.status === 409) reload()
        throw error
      }
    })
  }

  function changeDeadline(run: () => Promise<Team>, reportError: (message: string) => void) {
    return act(async () => {
      try {
        setTeam(await run())
      } catch (error) {
        if (error instanceof TeamRequestError && error.status === 409) reload()
        throw error
      }
    }, reportError)
  }

  return (
    <div className="space-y-5">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight wrap-anywhere">{current?.name ?? 'Tim'}</h1>
          {current && <p className="mt-1 text-sm text-slate-600">{current.role === 'leader' ? 'Ketua' : 'Anggota'} · {zoneLabel(zone)}</p>}
        </div>
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          {!!teams?.length && <label className="block min-w-0 text-sm font-semibold">Tim aktif
            <select className={`${inputClass} max-w-full sm:max-w-52`} value={selected} disabled={busy}
              onChange={event => {
                setError(''); setNeedsCalendar(false)
                onClearTaskLink()
                setSelected(event.target.value)
              }}>
              {teams.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>}
          {!!teams?.length && <details ref={menu} className="relative" onKeyDown={event => {
            if (event.key === 'Escape' && menu.current?.open) {
              event.stopPropagation()
              menu.current.open = false
              menuTrigger.current?.focus()
            }
          }}>
            <summary ref={menuTrigger} className={`${secondaryButton} cursor-pointer list-none`}>Kelola tim</summary>
            <div className="absolute left-0 z-10 mt-1.5 grid min-w-36 gap-1 rounded-lg border border-slate-200 bg-white p-1.5 shadow-md sm:left-auto sm:right-0">
              <button type="button" className="rounded px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => openAdmission('create')}>Buat tim</button>
              <button type="button" className="rounded px-3 py-2 text-left text-sm hover:bg-slate-50" onClick={() => openAdmission('join')}>Gabung tim</button>
            </div>
          </details>}
          <button type="button" className={secondaryButton} disabled={busy} onClick={() => { setError(''); reload() }}>Refresh</button>
        </div>
      </header>
      {admission && active && <AdmissionDialog mode={admission} busy={busy} error={error} onClose={closeAdmission}
        onSubmit={event => admit(event, admission === 'join')} />}
      {taskManagement?.teamId === selected && active && <TeamTaskDialog action={taskManagement.action} task={taskManagement.task}
        onClose={() => setTaskManagement(undefined)} onConfirm={saveTaskManagement} />}
      {error && !admission && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
      {linkedTaskMissing && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">
        Tugas dari notifikasi ini sudah dihapus atau tidak lagi tersedia di tim ini.
      </p>}
      {!teams && !error && <p role="status">Memuat tim…</p>}
      {teams?.length === 0 && <section className={card}>
        <h2 className="font-semibold">Belum ada tim</h2>
        <p className="mt-1 text-sm text-slate-600">Buat ruang untuk proyekmu atau gunakan kode undangan yang sudah kamu terima.</p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={primaryButton} onClick={() => openAdmission('create')}>Buat tim</button>
          <button type="button" className={secondaryButton} onClick={() => openAdmission('join')}>Gabung tim</button>
        </div>
      </section>}
      {selected && !current && !error && <p role="status">Memuat detail tim…</p>}
      {current && <>
        <div role="tablist" aria-label="Ruang tim" className="flex flex-wrap gap-1 border-b border-slate-200">
          {tabs.map((item, index) => <button key={item} id={`team-tab-${item}`} type="button" role="tab" aria-selected={tab === item}
            aria-controls="team-panel" tabIndex={tab === item ? 0 : -1} onClick={() => setTab(item)}
            onKeyDown={event => {
              const offset = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
              if (!offset) return
              event.preventDefault()
              const next = tabs[(index + offset + tabs.length) % tabs.length]
              setTab(next)
              document.getElementById(`team-tab-${next}`)?.focus()
            }}
            className={`border-b-2 px-3 py-2 text-sm font-semibold ${tab === item ? 'border-indigo-600 bg-indigo-50 text-indigo-900' : 'border-transparent text-slate-700 hover:bg-slate-100'}`}>
            {item}
          </button>)}
        </div>
        <div id="team-panel" role="tabpanel" aria-labelledby={`team-tab-${tab}`} className="space-y-4">
        {tab === 'Ringkasan' && <>
          <ProjectNote key={selected} note={current.project_note} editable={current.role === 'leader'} busy={busy}
            onSave={note => act(() => teamRequest(`/${selected}/note`, token, { note }))} />
          <div className="grid gap-4 sm:grid-cols-2">
          <section className={card}>
            <h2 className="font-semibold">{current.role === 'leader' ? 'Menunggu persetujuan' : 'Tugas yang perlu diajukan'}</h2>
            <p className="mt-1 text-sm text-slate-600">{current.role === 'leader' ? `${pendingCount} usulan menunggu keputusan.`
              : proposalsToSubmit.length ? `${proposalsToSubmit.length} tugas perlu diajukan atau diajukan ulang.` : 'Tidak ada tugas yang perlu usulan jadwal.'}</p>
            {current.role === 'leader' && pendingTasks.length > 0 && (
              <ul className="mt-3 space-y-2" aria-label="Daftar usulan menunggu keputusan">
                {pendingTasks.map(task => {
                  const pending = task.proposals.find(proposal => proposal.status === 'pending')
                  const isReplacement = Boolean(task.slot || (pending?.old_starts_at && pending?.old_ends_at))
                  return (
                    <li
                      key={task.id}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border p-3 text-sm ${isReplacement
                        ? 'border-violet-200 bg-violet-50/40'
                        : 'border-slate-200 bg-slate-50/80'}`}
                    >
                      <div className="min-w-0 flex-1 basis-40">
                        <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold ${isReplacement
                          ? 'bg-violet-100 text-violet-900'
                          : 'bg-indigo-100 text-indigo-900'}`}>
                          <span aria-hidden="true">✦</span>
                          {isReplacement ? 'Pengganti' : 'Usulan awal'}
                        </span>
                        <p className="mt-1 font-semibold wrap-anywhere text-slate-950">{task.title}</p>
                        <p className="text-xs text-slate-600 wrap-anywhere">{nameOf(task.assignee_id)}</p>
                      </div>
                      <button
                        type="button"
                        aria-label={`Tinjau ${task.title}`}
                        className={`${secondaryButton} shrink-0 px-3 py-1.5 text-xs`}
                        onClick={() => openTask(task.id, 'review')}
                      >
                        Tinjau
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
            {current.role === 'member' && proposalsToSubmit.length > 0 && <ul className="mt-2 space-y-2">
              {proposalsToSubmit.map(task => <li key={task.id}>
                <button type="button" className="rounded-sm text-left text-sm font-medium text-indigo-800 underline wrap-anywhere"
                  onClick={() => openTask(task.id, task.unavailability ? 'replacement' : 'proposal')}>
                  {task.unavailability ? 'Cari waktu pengganti' : proposalAction(task)} · {task.title}
                </button>
              </li>)}
            </ul>}
            <button type="button" className={`${primaryButton} mt-3`} onClick={() => {
              updateFilters({ scope: current.role === 'leader' ? 'all' : 'mine', member: '', pending: current.role === 'leader' && pendingCount > 0, activeOnly: false, cancelled: false })
              setTab('Tugas')
            }}>{current.role === 'leader' && pendingCount > 0 ? 'Tinjau semua usulan' : current.role === 'leader' ? 'Lihat tugas tim' : 'Buka tugas saya'}</button>
          </section>
          <section className={card}>
            <h2 className="font-semibold">Jadwal disetujui</h2>
            <p className="mt-1 text-sm text-slate-600">{current.tasks.filter(task => task.slot && !task.cancelled_at).length} slot Tim tersimpan.</p>
            <button type="button" className={`${secondaryButton} mt-3`} onClick={() => setTab('Jadwal')}>Buka Kalender Tim</button>
          </section>
          </div>
          {current.role === 'leader' && <section className={card} aria-labelledby="team-workload-heading">
            <h2 id="team-workload-heading" className="font-semibold">Beban tugas aktif per anggota</h2>
            {assignees.length === 0 ? <p className="mt-1 text-sm text-slate-600">Belum ada anggota tim.</p> :
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {assignees.map(person => {
                  const { count, minutes, unestimated } = workloads.get(person.id) ?? { count: 0, minutes: 0, unestimated: 0 }
                  return <li key={person.id} className="py-2">
                    <p className="font-semibold wrap-anywhere">{person.name}</p>
                    <p className="mt-0.5 text-slate-700">
                      {count} tugas aktif · {formatDuration(minutes) || '0 menit'} terestimasi · {unestimated} tugas tanpa estimasi
                    </p>
                  </li>
                })}
              </ul>}
          </section>}
          {deadlineQueue.length > 0 && <section className={card}>
            <h2 className="font-semibold">Perpanjangan deadline menunggu keputusan</h2>
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {deadlineQueue.map(({ task, request }) => <li key={request.id} className="py-2">
                <button type="button" className="text-left font-medium text-indigo-800 underline wrap-anywhere"
                  onClick={() => openTask(task.id, 'deadline')}>Tinjau perpanjangan · {task.title}</button>
                <p className="text-slate-700">{nameOf(task.assignee_id)} · Deadline usulan {formatInstant(Date.parse(request.proposed_due_at), zone)} {zoneLabel(zone)}</p>
              </li>)}
            </ul>
          </section>}
          {deadlineTasks.length > 0 && <section className={card}>
            <h2 className="font-semibold">Tugas dengan deadline</h2>
            <ul className="mt-2 divide-y divide-slate-100 text-sm">
              {deadlineTasks.map(task => <li key={task.id} className="py-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <button type="button" className="min-w-0 text-left font-medium text-indigo-800 underline wrap-anywhere"
                    onClick={() => openTask(task.id)}>{task.title}</button>
                  <TeamWorkStatusBadge status={task.work_status} />
                </div>
                <p className="mt-1 text-slate-700">Deadline <time dateTime={task.due_at}>{formatInstant(Date.parse(task.due_at), zone)} {zoneLabel(zone)}</time></p>
              </li>)}
            </ul>
          </section>}
          {reportGroups.size > 0 && <section className={card}>
            <h2 className="font-semibold">Laporan berhalangan</h2>
            <ul className="mt-3 space-y-3">
              {[...reportGroups.values()].map(({ report, reporterId, tasks, pending }) => <li key={report.report_id}
                id={`team-report-${report.report_id}`} tabIndex={-1} className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm">
                <p className="font-semibold">{nameOf(reporterId)} · {tasks.length || pending.length
                  ? `${new Set([...tasks.map(task => task.id), ...pending.map(item => item.task_id)]).size} tugas terdampak`
                  : 'Tidak ada tugas yang perlu dipindah'}</p>
                {report.starts_at && report.ends_at && <p>Berhalangan <SessionTime slot={{ starts_at: report.starts_at, ends_at: report.ends_at }} zone={zone} /></p>}
                {report.note && <p className="mt-1 whitespace-pre-wrap wrap-anywhere">{report.note}</p>}
                <ul className="my-2 space-y-1">{tasks.map(task => <li key={task.id}>
                  <button type="button" className="text-left font-medium text-indigo-800 underline wrap-anywhere"
                    onClick={() => openTask(task.id, task.proposals.some(proposal => proposal.status === 'pending') ? 'review' : 'detail')}>{task.title}</button>
                  {task.proposals.some(proposal => proposal.status === 'pending') && ' · Menunggu persetujuan'}
                </li>)}
                {pending.map(item => {
                  const task = current.tasks.find(entry => entry.id === item.task_id)
                  const proposal = task?.proposals.find(entry => entry.id === item.proposal_id)
                  return task && !task.cancelled_at && proposal && <li key={proposal.id}>
                    <button type="button" className="text-left font-medium text-indigo-800 underline wrap-anywhere"
                      onClick={() => openTask(task.id, proposal.status === 'pending' ? 'review' : 'detail')}>{task.title}</button>
                    {' · Usulan terdampak · '}{labels[proposal.status]} <SessionTime slot={proposal} zone={zone} />
                  </li>
                })}</ul>
                {report.starts_at && report.ends_at && Date.parse(report.ends_at) > Date.now() &&
                  <p className="text-slate-700">Rentang tetap berlaku sampai waktu selesai laporan.</p>}
                {(current.role === 'leader' || (reporterId === current.user_id && tasks.length > 1)) &&
                  tasks.some(task => !task.proposals.some(proposal => proposal.status === 'pending')) &&
                  <ReplacementSearch key={zone} report={report} tasks={tasks} zone={zone}
                    busy={busy} request={request} nameOf={nameOf} openTask={openTask} shared={tasks.length > 1}
                    onPropose={reporterId === current.user_id ? (entry, slot, version, reportError) => {
                      return propose(entry, slot, reportError, version).then(saved => {
                        if (saved) openTask(entry.id, 'review')
                        return saved
                      })
                    } : undefined} />}
              </li>)}
            </ul>
          </section>}
        </>}
        {tab === 'Jadwal' && <>
          <MemberFilter members={current.members} selected={scheduleMember} onChange={value => updateFilters({ scheduleMember: value })} />
          <TeamCalendar tasks={current.tasks.filter(task => !scheduleMember || task.assignee_id === scheduleMember)} nameOf={nameOf} zone={zone}
            userId={current.user_id} isLeader={current.role === 'leader'}
            week={week} onOpenTask={openTask} onWeekChange={next => setWeeks(previous => ({ ...previous, [`${selected}:${zone}`]: next }))} />
        </>}
        {tab === 'Anggota' && <section className={card}>
          <h2 className="text-xl font-semibold">Anggota tim</h2>
          {current.invite_code && <p className="mt-2 text-sm">Kode undangan <code className="ml-1 select-all rounded bg-indigo-50 px-2 py-1 font-semibold text-indigo-900">{current.invite_code}</code></p>}
          <ul className="mt-3 divide-y divide-slate-100 text-sm" aria-label="Daftar anggota">
            {orderedMembers.map(person => {
              const count = workloads.get(person.id)?.count ?? 0
              return <li key={person.id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
                <div className="flex min-w-0 flex-1 basis-56 items-start gap-3">
                  <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-indigo-100 font-semibold text-indigo-900">{initials(person.name)}</span>
                  <div className="min-w-0">
                    <p className="font-semibold wrap-anywhere">{person.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
                      <span className={`rounded-full px-2 py-0.5 font-medium ${person.role === 'leader' ? 'bg-indigo-100 text-indigo-900' : 'bg-slate-100 text-slate-800'}`}>{person.role === 'leader' ? 'Ketua' : 'Anggota'}</span>
                      {person.id === current.user_id && <span className="text-slate-600">Anda</span>}
                    </div>
                  </div>
                </div>
                <button type="button" className={`${secondaryButton} ml-12 shrink-0 sm:ml-0`}
                  aria-label={`Lihat ${count} tugas aktif ${person.name}`} onClick={() => {
                    updateFilters({ scope: 'all', member: person.id, pending: false, activeOnly: true, cancelled: false })
                    setTab('Tugas')
                  }}>{count} tugas aktif</button>
              </li>
            })}
          </ul>
        </section>}
        {tab === 'Tugas' && <>
        {current.role === 'leader' && orderedMembers.length > 0 && (
          <details className={card} key={selected + zone}>
            <summary className="cursor-pointer font-semibold">Tugaskan pekerjaan</summary>
            <p className="mt-1 text-xs text-slate-600">Tugas biasa cukup dengan judul, penanggung jawab, dan deadline.</p>
            <form key={assignmentFormVersion} className="mt-3" onSubmit={event => void assign(event)}>
            <fieldset className="space-y-3" disabled={assigning} aria-busy={assigning}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-sm font-medium">Judul<input name="title" required maxLength={200} className={inputClass} /></label>
              <label className="block text-sm font-medium">Penanggung jawab<select name="assignee" required className={inputClass} defaultValue="">
                <option value="" disabled>Pilih penanggung jawab</option>
                {orderedMembers.map(member => (
                  <option key={member.id} value={member.id}>{member.name}{member.id === current.user_id && ' (Anda)'}</option>
                ))}
              </select></label>
              <DateTimeField name="due" label={`Deadline (${zoneLabel(zone)})`} zone={zone} />
              <label className="block text-sm font-medium">Prioritas<select name="priority" className={inputClass} defaultValue="medium">
                {Object.entries(priorities).map(([id, item]) => <option key={id} value={id}>{item.label}</option>)}
              </select></label>
            </div>
            <label className="flex items-start gap-2 text-sm font-medium">
              <input name="needsCalendar" type="checkbox" checked={needsCalendar}
                onChange={event => { setNeedsCalendar(event.target.checked); setAssignmentError('') }} />
              <span>Jadwalkan sesi Tim
                <span className="block font-normal text-slate-600">Aktifkan untuk kegiatan yang perlu menyepakati jam, seperti rapat, review, atau latihan.</span>
              </span>
            </label>
            {needsCalendar && <fieldset><legend className="text-sm font-medium">Durasi sesi</legend><div className="grid max-w-sm grid-cols-2 gap-2">
              <label className="text-sm">Jam<input type="number" name="hours" min={0} max={35_791_394} defaultValue={0} required className={inputClass} /></label>
              <label className="text-sm">Menit<input type="number" name="minutes" min={0} max={59} defaultValue={0} required className={inputClass} /></label>
            </div></fieldset>}
            <button className={primaryButton} disabled={busy || assigning}>{assigning ? 'Menugaskan…' : 'Tugaskan'}</button>
            </fieldset>
            <p className="sr-only" role="status">{assigning ? 'Menugaskan…' : ''}</p>
            {assignmentError && <p role="alert" className="mt-3 rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{assignmentError}</p>}
            </form>
          </details>
        )}
        <div className={createdTask?.teamId === selected ? 'flex flex-wrap items-center gap-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900' : 'sr-only'}>
          <p ref={assignmentNotice} role="status" tabIndex={-1} className="wrap-anywhere focus-visible:outline-2 focus-visible:outline-emerald-700">
            {createdTask?.teamId === selected && <><strong>Tugas dibuat.</strong> {createdTask.title}</>}
          </p>
          {createdTask?.teamId === selected && <>
            <button type="button" className={secondaryButton} onClick={() => openTask(createdTask.id)}>Lihat tugas</button>
            <button type="button" className={secondaryButton} onClick={() => {
              setCreatedTask(undefined)
              document.getElementById('team-tab-Tugas')?.focus()
            }}>Tutup pesan</button>
          </>}
        </div>
        {current.role === 'leader' && current.members.length === 1 && <p className="text-sm text-slate-600">Bagikan kode tim agar anggota bisa bergabung dan menerima tugas.</p>}
        <h2 className="text-xl font-semibold">Tugas Tim</h2>
        {current.role === 'member' && <UnavailabilityForm key={selected + zone} zone={zone} request={request} busy={busy} saved={reload} />}
        <div className="flex flex-wrap items-end gap-3">
          <div role="group" aria-label="Cakupan tugas" className="flex flex-wrap gap-2">
            <button type="button" className={!viewFilters.cancelled && viewFilters.scope === 'mine' ? primaryButton : secondaryButton}
              aria-pressed={!viewFilters.cancelled && viewFilters.scope === 'mine'}
              onClick={() => updateFilters({ scope: 'mine', member: '', pending: false, cancelled: false })}>Tugas saya</button>
            <button type="button" className={!viewFilters.cancelled && viewFilters.scope === 'all' ? primaryButton : secondaryButton}
              aria-pressed={!viewFilters.cancelled && viewFilters.scope === 'all'}
              onClick={() => updateFilters({ scope: 'all', pending: false, activeOnly: false, cancelled: false })}>Semua tugas</button>
            {cancelledCount > 0 && <button type="button" className={viewFilters.cancelled ? primaryButton : secondaryButton}
              aria-pressed={Boolean(viewFilters.cancelled)}
              onClick={() => updateFilters({ scope: 'all', member: '', pending: false, activeOnly: false, cancelled: true })}>Dibatalkan ({cancelledCount})</button>}
          </div>
          {current.role === 'leader' && <button type="button" aria-pressed={viewFilters.pending}
            className={viewFilters.pending ? primaryButton : secondaryButton}
            onClick={() => updateFilters({ pending: !viewFilters.pending, scope: 'all', member: '', activeOnly: false, cancelled: false })}>Menunggu persetujuan ({pendingCount})</button>}
          {viewFilters.scope === 'all' && <MemberFilter members={current.members} selected={member} onChange={value => updateFilters({ member: value })} />}
          {!viewFilters.cancelled && <label className="inline-flex items-center gap-2 py-2 text-sm font-medium">
            <input type="checkbox" checked={viewFilters.activeOnly} onChange={event => updateFilters({ activeOnly: event.target.checked })} /> Tugas aktif saja
          </label>}
        </div>
        <p ref={completionNotice} tabIndex={-1} role="status"
          className={completion?.teamId === selected ? 'rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900 wrap-anywhere focus-visible:outline-2 focus-visible:outline-emerald-700' : 'sr-only'}>
          {completion?.teamId === selected && `${completion.title} ditandai Selesai.`}
        </p>
        <div className={taskNotice?.teamId === selected ? 'flex flex-wrap items-center gap-3 rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900' : 'sr-only'}>
          <p ref={managementNotice} tabIndex={-1} role="status" className="wrap-anywhere focus-visible:outline-2 focus-visible:outline-emerald-700">
            {taskNotice?.teamId === selected && `${taskNotice.title} ${taskNoticeLabels[taskNotice.action]}.`}
          </p>
          {taskNotice?.teamId === selected && taskNotice.action === 'cancel' && (
            <button type="button" className={secondaryButton} onClick={() => {
              setTaskNotice(undefined)
              document.getElementById('team-tab-Tugas')?.focus()
            }}>Tutup pesan</button>
          )}
        </div>
        {visibleTasks.length === 0 && <p className="text-sm text-slate-600">{current.tasks.length ? 'Tidak ada tugas untuk filter ini.' : 'Belum ada tugas yang dibagikan.'}</p>}
        <ul className="space-y-4">
          {visibleTasks.map(task => {
            const pending = task.proposals.find(item => item.status === 'pending')
            const activeTask = !task.cancelled_at && task.work_status !== 'done'
            const replacement = activeTask ? task.unavailability : null
            const group = replacement && reportGroups.get(replacement.report_id)
            const canPropose = activeTask && task.assignee_id === current.user_id && task.duration_minutes !== null
            const retry = activeTask && !pending && needsRetry(task)
            const primaryProposal = canPropose && !pending && !replacement && (!task.slot || retry)
            const primaryReport = canPropose && !pending && task.slot && !replacement && !retry
            const proposalForm = task.duration_minutes !== null && canPropose && !pending && (!replacement || retry) && <details key={`proposal-${zone}`} data-task-proposal="">
              <summary className={`${primaryProposal ? primaryButton : secondaryButton} inline-flex cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
                {proposalAction(task)}
              </summary>
              <TeamProposalForm duration={task.duration_minutes} due={task.due_at} zone={zone} busy={busy}
                onSend={(slot, reportError) => propose(task, slot, reportError)} />
            </details>
            const absenceForm = canPropose && !pending && task.slot && <UnavailabilityForm key={`absence-${zone}`}
              task={task} zone={zone} request={request} busy={busy} saved={reload} primary={Boolean(primaryReport)} />
            return <li key={task.id} id={`team-task-${task.id}`} tabIndex={-1} className={`${card} team-task-card`}>
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                  <h3 className="min-w-0 font-semibold wrap-anywhere">{task.title}</h3>
                  {task.cancelled_at ? <TeamCancelledBadge /> : pending ? <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-900">{labels.pending}</span>
                    : replacement ? <span className={rescheduleBadge}>{needsReschedule}</span> :
                      <span className="team-task-work-summary"><TeamWorkStatusBadge status={task.work_status} /></span>}
                </div>
                {current.role === 'leader' && <TeamTaskActions title={task.title} busy={busy}
                  cancelled={Boolean(task.cancelled_at)} canCancel={!task.cancelled_at && task.work_status !== 'done'}
                  onSelect={action => manageTask(task, action)} />}
              </div>
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-slate-700">
                <span className="wrap-anywhere">{nameOf(task.assignee_id)}</span>
                <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ${priorities[task.priority].badge}`}>Prioritas {priorities[task.priority].label.toLowerCase()}</span>
              </p>
              {!(canRequestDeadline(task) && task.deadline_requests.some(item => item.status === 'pending')) &&
                <p className="mt-1 text-sm text-slate-700">Deadline berlaku · <time dateTime={task.due_at}>{formatInstant(Date.parse(task.due_at), zone)} {zoneLabel(zone)}</time></p>}
              {task.duration_minutes !== null && (() => {
                const currentSlot = task.slot ?? (pending?.old_starts_at && pending?.old_ends_at
                  ? { starts_at: pending.old_starts_at, ends_at: pending.old_ends_at }
                  : null)
                const isReplacementProposal = Boolean(pending && currentSlot)
                return <section aria-label="Jadwal tugas" className="mt-3 space-y-2.5 border-y border-slate-100 py-3 text-sm">
                {pending ? (
                  isReplacementProposal && currentSlot ? (
                    <div className="space-y-2">
                      <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <p className="text-xs font-semibold text-slate-700">Jadwal saat ini</p>
                            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[11px] font-semibold text-slate-800">Berlaku saat ini</span>
                          </div>
                          <p className="mt-1.5 font-medium text-slate-950"><SessionTime slot={currentSlot} zone={zone} /></p>
                        </div>
                        <div
                          className="rounded-xl border border-dashed border-violet-300 bg-violet-50/40 p-3 focus-visible:outline-2 focus-visible:outline-indigo-600"
                          data-task-review={current.role !== 'leader' || task.cancelled_at ? '' : undefined}
                          tabIndex={current.role !== 'leader' || task.cancelled_at ? -1 : undefined}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <p className="text-xs font-semibold text-violet-900">Usulan pengganti</p>
                            <span className="rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-900">Menunggu keputusan</span>
                          </div>
                          <p className="mt-1.5 font-medium text-slate-950"><SessionTime slot={pending} zone={zone} /></p>
                        </div>
                      </div>
                      <p className="text-xs text-slate-600">Pengganti masuk Kalender setelah persetujuan berhasil.</p>
                    </div>
                  ) : (
                    <div
                      className="rounded-xl border border-dashed border-indigo-200 bg-indigo-50/40 p-3 focus-visible:outline-2 focus-visible:outline-indigo-600"
                      data-task-review={current.role !== 'leader' || task.cancelled_at ? '' : undefined}
                      tabIndex={current.role !== 'leader' || task.cancelled_at ? -1 : undefined}
                    >
                      <p className="text-xs font-semibold text-indigo-900">Jam yang diajukan</p>
                      <p className="mt-1 font-medium text-slate-950"><SessionTime slot={pending} zone={zone} /></p>
                    </div>
                  )
                ) : task.slot ? (
                  <p className="flex flex-wrap gap-x-2 gap-y-1">
                    <strong>{task.cancelled_at ? 'Riwayat jadwal' : replacement ? 'Jadwal saat ini' : 'Jadwal disetujui'}</strong>
                    <SessionTime slot={task.slot} zone={zone} />
                  </p>
                ) : activeTask && !retry ? (
                  <p className="text-slate-600">Belum ada usulan jadwal</p>
                ) : null}
                {pending && current.role === 'leader' && !task.cancelled_at && <details data-review-disclosure="">
                  <summary className={`${primaryButton} inline-flex cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>Tinjau usulan</summary>
                  <div className="mt-2 flex flex-wrap gap-2 focus-visible:outline-2 focus-visible:outline-indigo-600"
                    role="group" aria-label="Keputusan usulan jadwal" data-task-review="" tabIndex={-1}>
                    {activeTask && <button type="button" className={primaryButton} disabled={busy} onClick={() => void decide(pending.id, true)}>Setujui</button>}
                    <button type="button" className={secondaryButton} disabled={busy} onClick={() => void decide(pending.id, false)}>Tolak</button>
                  </div>
                </details>}
                {retry && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-950">
                  {task.proposals[0].status === 'conflict'
                    ? `Bentrok · Waktu usulan tidak tersedia.${task.slot ? ' Jadwal saat ini tetap berlaku.' : ''}`
                    : `Usulan terakhir ditolak.${task.slot ? ' Jadwal saat ini tetap berlaku.' : ''}`}
                </p>}
                {primaryReport && absenceForm}
                {canPropose && !pending && replacement && <ReplacementSearch key={`replacement-${zone}-${replacement.report_id}`}
                  report={replacement} tasks={[task]} zone={zone}
                  busy={busy} request={request} nameOf={nameOf}
                  onPropose={(entry, slot, version, reportError) => propose(entry, slot, reportError, version)} />}
                {primaryProposal && proposalForm}
                {group && group.tasks.length + group.pending.filter(item => !group.tasks.some(entry => entry.id === item.task_id)).length > 1 &&
                  <button type="button" className="block cursor-pointer rounded font-medium text-indigo-800 underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-indigo-600"
                    onClick={() => { setFocusReport(group.report.report_id); setTab('Ringkasan') }}>Lihat rencana bersama</button>}
              </section>
              })()}
              {task.duration_minutes === null && !task.cancelled_at && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-slate-800">Progres tugas</span>
                    <TeamWorkStatusBadge status={task.work_status} />
                    {task.checklist.length > 0 && (
                      <span className="text-slate-600 tabular-nums">
                        {task.checklist.filter(item => item.completed).length} dari {task.checklist.length} item selesai
                      </span>
                    )}
                  </div>
                  {task.checklist.length > 0 && (
                    <progress
                      aria-label="Progres checklist"
                      value={task.checklist.filter(item => item.completed).length}
                      max={task.checklist.length}
                      className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-200 accent-indigo-600 [&::-moz-progress-bar]:bg-indigo-600 [&::-webkit-progress-bar]:bg-slate-200 [&::-webkit-progress-value]:bg-indigo-600"
                    />
                  )}
                </div>
              )}
              {task.duration_minutes === null && <TeamDeadlineRequests key={zone} task={task} zone={zone}
                canSend={task.assignee_id === current.user_id && canRequestDeadline(task)}
                canDecide={current.role === 'leader'} busy={busy} nameOf={nameOf}
                onSend={(due, reason, reportError) => changeDeadline(() => submitProposal<Team>(`/tasks/${task.id}/deadline-requests`, { proposed_due_at: due, reason }), reportError)}
                onDecide={(id, approve, reportError) => changeDeadline(() => request<Team>(`/deadline-requests/${id}/decision`, { approve }), reportError)} />}
              <details data-task-detail="" className="mt-3">
              <summary className="cursor-pointer rounded text-sm font-semibold text-indigo-800 focus-visible:outline-2 focus-visible:outline-indigo-600">
                Detail pekerjaan
              </summary>
              <h4 className="mt-2 text-sm font-semibold">Deskripsi</h4>
              <p className="whitespace-pre-wrap text-sm text-slate-700 wrap-anywhere">{task.description || 'Belum ada deskripsi.'}</p>
              <TeamTaskProgress title={task.title} status={task.work_status} items={task.checklist} busy={busy}
                editable={!task.cancelled_at && (current.role === 'leader' || task.assignee_id === current.user_id)}
                path={`/${selected}/tasks/${task.id}`} write={write}
                setStatus={(status, report) => setWorkStatus(task, status, report)}
                toggleItem={(itemId, checked, report) => toggleChecklist(task.id, itemId, checked, report)} />
              {replacement?.note && <p className="mt-3 whitespace-pre-wrap text-sm wrap-anywhere">Catatan berhalangan · {replacement.note}</p>}
              {(absenceForm && !primaryReport || proposalForm && !primaryProposal) && <div className="mt-3 space-y-2">
                {!primaryReport && absenceForm}
                {!primaryProposal && proposalForm}
              </div>}
              </details>
              {task.proposals.some(item => item.status !== 'pending') && <details className="mt-3 text-sm">
                <summary className="cursor-pointer font-semibold">Riwayat keputusan</summary>
                <ul className="mt-2 space-y-2">
                  {task.proposals.filter(item => item.status !== 'pending').map(item => <li key={item.id} data-team-history-id={item.id} tabIndex={-1}>
                    <strong>{labels[item.status]}</strong> · <SessionTime slot={item} zone={zone} />
                    {item.decided_at && item.decided_by && <p className="text-slate-600">{nameOf(item.decided_by)} · {formatInstant(Date.parse(item.decided_at), zone)} {zoneLabel(zone)}</p>}
                  </li>)}
                </ul>
              </details>}
            </li>
          })}
        </ul>
        </>}
        </div>
      </>}
    </div>
  )
}
