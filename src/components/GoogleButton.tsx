import { useEffect, useRef } from 'react'

// Google Identity Services button. Hidden until VITE_GOOGLE_CLIENT_ID is set.
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID || ''
const SCRIPT = 'https://accounts.google.com/gsi/client'

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize: (options: Record<string, unknown>) => void
          renderButton: (el: HTMLElement, options: Record<string, unknown>) => void
        }
      }
    }
  }
}

let loading: Promise<void> | null = null
function loadScript() {
  loading ??= new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = SCRIPT
    script.async = true
    script.onload = () => resolve()
    script.onerror = () => reject(new Error('Google sign-in failed to load'))
    document.head.appendChild(script)
  })
  return loading
}

export default function GoogleButton({ onCredential }: { onCredential: (credential: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  const callback = useRef(onCredential)
  callback.current = onCredential

  useEffect(() => {
    if (!GOOGLE_CLIENT_ID) return
    let cancelled = false
    loadScript()
      .then(() => {
        if (cancelled || !box.current || !window.google) return
        window.google.accounts.id.initialize({
          client_id: GOOGLE_CLIENT_ID,
          callback: (response: { credential: string }) => callback.current(response.credential),
        })
        window.google.accounts.id.renderButton(box.current, { theme: 'outline', size: 'large', width: 320 })
      })
      .catch(() => {}) // blocked script: email sign-in still works
    return () => {
      cancelled = true
    }
  }, [])

  return GOOGLE_CLIENT_ID ? <div className="google" ref={box} /> : null
}
