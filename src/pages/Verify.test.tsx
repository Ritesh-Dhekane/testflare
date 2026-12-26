// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Me } from '../api'
import Verify from './Verify'

const me: Me = {
  user: { id: 'u', email: 'a@b.co', name: null, emailVerified: false },
  company: null,
  subscription: { status: 'none' },
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function setup(url: string, onDone: () => Promise<void>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('{"ok":true}', { status: 200 })),
  )
  render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/verify" element={<Verify me={me} onDone={onDone} />} />
        <Route path="/" element={<p>dashboard</p>} />
      </Routes>
    </MemoryRouter>,
  )
}

describe('Verify', () => {
  it('leaves for the dashboard only after the signed-in state has refreshed (code)', async () => {
    let finish!: () => void
    const onDone = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    setup('/verify', onDone)
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '123456' } })
    fireEvent.click(screen.getByRole('button', { name: 'Verify' }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(screen.queryByText('dashboard')).toBeNull() // still waiting for the refresh
    finish()
    await screen.findByText('dashboard')
  })

  it('does the same for the emailed link', async () => {
    let finish!: () => void
    const onDone = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    setup('/verify?token=' + 'x'.repeat(30), onDone)
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(screen.queryByText('dashboard')).toBeNull()
    finish()
    await screen.findByText('dashboard')
  })
})
