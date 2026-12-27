type Choice = { outcome: 'accepted' | 'dismissed' }
type PromptEvent = Event & { prompt: () => Promise<Choice | void>; userChoice: Promise<Choice> }
let offer: PromptEvent | undefined
export const installed = () =>
  window.matchMedia('(display-mode: standalone)').matches ||
  (navigator as Navigator & { standalone?: boolean }).standalone === true
export const canPrompt = () => !!offer
export async function installApp() {
  const event = offer
  offer = undefined
  if (!event) return false
  await event.prompt()
  return (await event.userChoice).outcome === 'accepted'
}
const script = () => new URL('./service-worker.js', location.href).href
export function offlineReady() {
  return navigator.serviceWorker?.controller?.scriptURL === script()
}
export async function prepare() {
  if (!window.isSecureContext || !navigator.serviceWorker) throw Error('unsupported')
  const registration = await navigator.serviceWorker.register(script(), {
    scope: './',
    updateViaCache: 'none',
  })
  const expected = new URL('./', location.href).href
  if (registration.scope !== expected) throw Error('scope')
  const installing = registration.installing
  if (installing && installing.state !== 'activated') {
    await new Promise<void>((ok, fail) => {
      const end = (error?: Error) => {
        clearTimeout(timer)
        installing.removeEventListener('statechange', check)
        error ? fail(error) : ok()
      }
      const check = () => {
        if (installing.state === 'redundant') end(Error('cache'))
        else if (
          installing.state === 'activated' ||
          (registration.active && installing.state === 'installed')
        )
          end()
      }
      const timer = setTimeout(() => end(Error('timeout')), 45000)
      installing.addEventListener('statechange', check)
      check()
    })
  }
  const active = await navigator.serviceWorker.ready
  if (active.scope !== expected || active.active?.scriptURL !== script()) throw Error('invalid worker')
}
export function watchInstall() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    offer = event as PromptEvent
  })
  window.addEventListener('appinstalled', () => {
    offer = undefined
  })
  if (installed() && navigator.onLine) void prepare().catch(() => {})
}
