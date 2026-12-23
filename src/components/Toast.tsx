import { createContext, useCallback, useContext, useState, type ReactNode } from 'react'

const ToastContext = createContext<(message: string) => void>(() => {})
export const useToast = () => useContext(ToastContext)

// A short confirmation at the bottom of the screen. Errors stay inline next to their form.
export function ToastProvider({ children }: { children: ReactNode }) {
  const [message, setMessage] = useState<{ id: number; text: string } | null>(null)
  const show = useCallback((text: string) => {
    const id = Date.now()
    setMessage({ id, text })
    setTimeout(() => setMessage((m) => (m?.id === id ? null : m)), 3500)
  }, [])
  return (
    <ToastContext value={show}>
      {children}
      <div className="toast" role="status" aria-live="polite">
        {message?.text}
      </div>
    </ToastContext>
  )
}
