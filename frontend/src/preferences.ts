import { useLayoutEffect, useState } from 'react'

export type ThemePreference = 'system' | 'light' | 'dark'
const themeKey = 'rangkai.theme'

function preferredTheme(): ThemePreference {
  try {
    const saved = localStorage.getItem(themeKey)
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved
  } catch { /* use the light default */ }
  return 'light'
}

export function useThemePreference() {
  const [theme, setTheme] = useState(preferredTheme)

  useLayoutEffect(() => {
    const device = window.matchMedia('(prefers-color-scheme: dark)')
    const apply = () => {
      document.documentElement.dataset.theme = theme === 'system' ? (device.matches ? 'dark' : 'light') : theme
    }
    apply()
    if (theme === 'system') device.addEventListener('change', apply)
    return () => device.removeEventListener('change', apply)
  }, [theme])

  function changeTheme(value: ThemePreference) {
    setTheme(value)
    try { localStorage.setItem(themeKey, value) } catch { /* keeps the current session usable */ }
  }

  return [theme, changeTheme] as const
}
