export const primaryButton =
  'inline-flex items-center justify-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-indigo-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-wait disabled:opacity-60'
export const secondaryButton =
  'rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:opacity-60'
export const inputClass =
  'mt-2 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-sm font-normal text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-indigo-600'
export const priorities = {
  low: { label: 'Rendah', rank: 0, badge: 'bg-slate-100 text-slate-700 ring-slate-200' },
  medium: { label: 'Sedang', rank: 1, badge: 'bg-amber-50 text-amber-900 ring-amber-200' },
  high: { label: 'Tinggi', rank: 2, badge: 'bg-rose-50 text-rose-800 ring-rose-200' },
}

export type Priority = keyof typeof priorities

export function initials(name: string) {
  return name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toLocaleUpperCase('id')
}
