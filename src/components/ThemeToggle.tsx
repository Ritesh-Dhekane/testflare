import { useState } from 'react'

type Theme = 'system' | 'light' | 'dark'
const KEY = 'tf_theme'

function apply(theme: Theme) {
  if (theme === 'system') document.documentElement.removeAttribute('data-theme')
  else document.documentElement.dataset.theme = theme
}

// Applied at startup (see main.tsx) so the page doesn't flash the wrong theme.
export const startTheme = () => apply((localStorage.getItem(KEY) as Theme) || 'system')

export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>((localStorage.getItem(KEY) as Theme) || 'system')
  return (
    <label>
      Theme
      <select
        value={theme}
        onChange={(e) => {
          const next = e.target.value as Theme
          setTheme(next)
          localStorage.setItem(KEY, next)
          apply(next)
        }}
      >
        <option value="system">Match my device</option>
        <option value="light">Light</option>
        <option value="dark">Dark</option>
      </select>
    </label>
  )
}
