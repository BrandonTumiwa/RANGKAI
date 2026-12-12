const dayMs = 86_400_000
const zonePreference = 'rangkai.personal.time-zone'

export const namedZones = {
  'Asia/Jakarta': 'Jakarta (WIB)',
  'Asia/Makassar': 'Bali/Makassar (WITA)',
  'Asia/Jayapura': 'Jayapura (WIT)',
} as const

export function zoneLabel(zone: string) {
  return ({ 'Asia/Jakarta': 'WIB', 'Asia/Makassar': 'WITA', 'Asia/Jayapura': 'WIT' } as Record<string, string>)[zone] ?? zone
}

export const deviceZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'

export function preferredZone() {
  try {
    const saved = localStorage.getItem(zonePreference)
    if (saved) {
      new Intl.DateTimeFormat('id-ID', { timeZone: saved })
      return saved
    }
  } catch { /* use the device zone */ }
  return deviceZone
}

export function rememberZone(zone: string) {
  try { localStorage.setItem(zonePreference, zone) } catch { /* keeps the current session usable */ }
}

const partsByZone = new Map<string, Intl.DateTimeFormat>()

function wallParts(instant: number, zone: string) {
  let format = partsByZone.get(zone)
  if (!format) {
    format = new Intl.DateTimeFormat('en-CA', {
      timeZone: zone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    partsByZone.set(zone, format)
  }
  const p = Object.fromEntries(format.formatToParts(instant).map(({ type, value }) => [type, value]))
  return `${p.year.padStart(4, '0')}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}`
}

export function localDate(instant: number, zone: string) {
  return wallParts(instant, zone).slice(0, 10)
}

export function wallInstant(input: string, zone: string): string | null {
  const wall = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(input) ? `${input}:00` : input
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(wall)) return null
  const guess = Date.parse(`${wall}Z`)
  if (!Number.isFinite(guess)) return null
  const matches = new Set<number>()
  for (const probe of [guess - dayMs, guess, guess + dayMs]) {
    const offset = Date.parse(`${wallParts(probe, zone)}Z`) - probe
    const candidate = guess - offset
    if (wallParts(candidate, zone) === wall) matches.add(candidate)
  }
  return matches.size === 1 ? new Date([...matches][0]).toISOString() : null
}

export function formInstant(fields: FormData, name: string, zone: string) {
  const value = fields.get(name)
  return typeof value === 'string' ? wallInstant(value, zone) : null
}

export function dateStamp(date: string) {
  return Date.parse(`${date}T00:00:00Z`)
}

export function addDays(date: string, days: number) {
  return new Date(dateStamp(date) + days * dayMs).toISOString().slice(0, 10)
}

export function mondayOf(date: string) {
  return addDays(date, -((new Date(dateStamp(date)).getUTCDay() + 6) % 7))
}

export function calendarLink(startsAt: string, zone: string) {
  return `#kalender?date=${localDate(Date.parse(startsAt), zone)}`
}

export function formatClock(instant: number, zone: string) {
  return wallParts(instant, zone).slice(11, 16)
}

type CalendarBounds = { id: string; starts_at: string; ends_at: string }

export function entriesForLocalDay<T extends CalendarBounds>(entries: T[], date: string, zone: string) {
  return entries.filter(entry =>
    localDate(Date.parse(entry.starts_at), zone) <= date && localDate(Date.parse(entry.ends_at) - 1, zone) >= date)
    .sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.id.localeCompare(b.id))
}

export function calendarDayTime(entry: CalendarBounds, date: string, zone: string) {
  const start = Date.parse(entry.starts_at)
  const end = Date.parse(entry.ends_at)
  return `${localDate(start, zone) < date ? '00:00' : formatClock(start, zone)}–${localDate(end, zone) > date ? '00:00 (hari berikutnya)' : formatClock(end, zone)}`
}

export function calendarEntryState(entry: CalendarBounds, now: number) {
  if (Date.parse(entry.ends_at) <= now) return 'Sudah lewat'
  return Date.parse(entry.starts_at) <= now ? 'Sedang berlangsung' : 'Berikutnya'
}

const dateFormatter = new Intl.DateTimeFormat('id-ID', { timeZone: 'UTC', dateStyle: 'medium' })

export function formatInstant(instant: number, zone: string) {
  return `${dateFormatter.format(dateStamp(localDate(instant, zone)))}, ${formatClock(instant, zone)}`
}

export function formatDuration(minutes: number) {
  const hours = Math.floor(minutes / 60)
  const remainder = minutes % 60
  return [hours && `${hours} jam`, remainder && `${remainder} menit`].filter(Boolean).join(' ')
}
