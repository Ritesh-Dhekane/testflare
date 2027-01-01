import { useCallback, useEffect, useState } from 'react'
import { Navigate, Route, Routes, useLocation, useSearchParams } from 'react-router'
import { api, nextPath, type Me } from './api'
import AppPage from './pages/AppPage'
import AuthForm from './pages/AuthForm'
import Dashboard from './pages/Dashboard'
import Docs from './pages/Docs'
import ForgotPassword from './pages/ForgotPassword'
import Join from './pages/Join'
import Landing from './pages/Landing'
import ResetPassword from './pages/ResetPassword'
import Verify from './pages/Verify'

// undefined while loading, null when signed out.
function useMe() {
  const [me, setMe] = useState<Me | null | undefined>(undefined)
  // Returns a promise so callers can wait for the new state before they navigate.
  const refresh = useCallback(async () => {
    await api<Me>('/auth/me')
      .then(setMe)
      .catch(() => setMe(null)) // signed out (or the API is unreachable): show sign-in
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  return { me, refresh }
}

export default function App() {
  const { me, refresh } = useMe()
  const [params] = useSearchParams()
  const { pathname } = useLocation()
  if (me === undefined) return <div className="loading" aria-busy="true" />
  const after = nextPath(params)
  return (
    <Routes>
      <Route path="/docs" element={<Docs signedIn={!!me} />} />
      <Route path="/a/:slug" element={<AppPage me={me} />} />
      <Route
        path="/signup"
        element={me ? <Navigate to={after} replace /> : <AuthForm mode="signup" onDone={refresh} />}
      />
      <Route
        path="/signin"
        element={me ? <Navigate to={after} replace /> : <AuthForm mode="login" onDone={refresh} />}
      />
      <Route path="/forgot" element={me ? <Navigate to="/" replace /> : <ForgotPassword />} />
      <Route path="/reset" element={<ResetPassword onDone={refresh} />} />
      <Route
        path="/join"
        element={
          !me ? (
            <Navigate to="/signin?next=%2Fjoin" replace />
          ) : !me.user.emailVerified ? (
            <Navigate to="/verify" replace />
          ) : (
            <Join onDone={refresh} />
          )
        }
      />
      <Route path="/verify" element={<Verify me={me} onDone={refresh} />} />
      <Route
        path="/*"
        element={
          !me ? (
            pathname === '/' ? (
              <Landing />
            ) : (
              <Navigate to="/signin" replace />
            )
          ) : !me.user.emailVerified ? (
            <Navigate to="/verify" replace />
          ) : (
            <Dashboard me={me} onChange={refresh} />
          )
        }
      />
    </Routes>
  )
}
