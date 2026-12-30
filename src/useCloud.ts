import { useEffect, useState, useCallback, useRef } from 'react'
declare const __WORDCUT_CLOUD__: boolean

export const cloudEnabled = typeof __WORDCUT_CLOUD__ !== 'undefined' && __WORDCUT_CLOUD__
export type Connection = 'checking' | 'locked' | 'offline' | 'connected'
type Session = { state: Connection; drafts: boolean; longRender?: boolean }
const locked: Session = { state: 'locked', drafts: false }
const offline: Session = { state: 'offline', drafts: false }

async function request(action: 'session' | 'lock' | 'unlock', code?: string): Promise<Session> {
  if (!cloudEnabled) return locked
  try {
    const response = await fetch('/api/cloud/' + action, {
      method: action === 'session' ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      redirect: 'error',
      headers: code ? { Authorization: 'Bearer ' + code } : {},
      signal: AbortSignal.timeout(10000),
    })
    if (response.status === 401) return locked
    if (!response.ok) return offline
    const data = await response.json()
    if (!data.ok) return offline
    if (action === 'unlock' || action === 'lock') return request('session')
    return data.ready === true
      ? { state: 'connected', drafts: data.drafts === true, longRender: data.longRender === true }
      : offline
  } catch {
    return offline
  }
}

export function useCloud() {
  const [session, set] = useState<Session>(cloudEnabled ? { state: 'checking', drafts: false } : locked)
  const generation = useRef(0)
  const changing = useRef(false)
  const access = useCallback(async (code?: string): Promise<Connection> => {
    if (changing.current) return 'checking'
    const id = ++generation.current
    changing.current = code !== undefined
    const next = await request(code === undefined ? 'session' : code === '' ? 'lock' : 'unlock', code)
    if (id !== generation.current) return 'checking'
    changing.current = false
    set(next)
    return next.state
  }, [])
  useEffect(() => {
    if (!cloudEnabled) return
    const check = () => {
      void access()
    }
    check()
    window.addEventListener('online', check)
    return () => {
      generation.current++
      changing.current = false
      window.removeEventListener('online', check)
    }
  }, [access])
  return { ...session, access }
}
