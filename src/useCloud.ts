import { useEffect, useState } from 'react'
declare const __WORDCUT_CLOUD__: boolean

export const cloudEnabled = typeof __WORDCUT_CLOUD__ !== 'undefined' && __WORDCUT_CLOUD__
export type Connection = 'checking' | 'locked' | 'offline' | 'connected'

async function request(action: 'session' | 'lock' | 'unlock', code?: string): Promise<Connection> {
  if (!cloudEnabled) return 'locked'
  try {
    const response = await fetch('/api/cloud/' + action, {
      method: action === 'session' ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: code ? { Authorization: 'Bearer ' + code } : {},
      signal: AbortSignal.timeout(10000),
    })
    if (response.status === 401) return 'locked'
    if (!response.ok) return 'offline'
    const data = await response.json()
    if (!data.ok) return 'offline'
    if (action === 'unlock' || action === 'lock') return request('session')
    return data.ready ? 'connected' : 'offline'
  } catch {
    return 'offline'
  }
}

export function useCloud() {
  const [state, set] = useState<Connection>(cloudEnabled ? 'checking' : 'locked')
  useEffect(() => {
    if (!cloudEnabled) return
    let active = true
    const check = () => {
      void request('session').then((v) => {
        if (active) set(v)
      })
    }
    check()
    window.addEventListener('online', check)
    return () => {
      active = false
      window.removeEventListener('online', check)
    }
  }, [])
  async function access(code?: string) {
    const next = await request(code === undefined ? 'session' : code === '' ? 'lock' : 'unlock', code)
    set(next)
    return next
  }
  return { state, access }
}
