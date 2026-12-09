export type Suggestion = {
  slots: { starts_at: string; ends_at: string }[]
  requested_sessions: number
  missing_sessions: number
  message: string | null
}

const wibFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short',
})
const wibSecondsFormatter = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'medium',
})

function formatWib(timestamp: string) {
  const date = new Date(timestamp)
  const formatter = date.getUTCSeconds() ? wibSecondsFormatter : wibFormatter
  return `${formatter.format(date)} WIB`
}

export function ScheduleResult({ suggestion }: { suggestion: Suggestion }) {
  return (
    <div role="status" className="mt-4 border-t border-indigo-100 pt-3 text-sm text-slate-700">
      {suggestion.slots.length > 0 && (
        <>
          <p className="font-semibold text-indigo-900">Usulan waktu</p>
          <ul className="mt-2 space-y-2">
            {suggestion.slots.map(slot => (
              <li key={slot.starts_at}>
                <p>Mulai <time dateTime={slot.starts_at}>{formatWib(slot.starts_at)}</time></p>
                <p>Selesai <time dateTime={slot.ends_at}>{formatWib(slot.ends_at)}</time></p>
              </li>
            ))}
          </ul>
        </>
      )}
      {suggestion.message && <p className={suggestion.slots.length ? 'mt-3' : undefined}>{suggestion.message}</p>}
    </div>
  )
}
