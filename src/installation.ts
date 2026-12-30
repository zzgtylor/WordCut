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
function contact(worker: ServiceWorker, type: 'status' | 'prepare') {
  return new Promise<boolean>((resolve) => {
    const { port1, port2 } = new MessageChannel()
    const finish = (result: boolean) => {
      clearTimeout(timer)
      port1.close()
      resolve(result)
    }
    const timer = setTimeout(() => finish(false), type === 'status' ? 3500 : 45000)
    port1.onmessage = (e) => finish(e.data === true)
    port1.onmessageerror = () => finish(false)
    try {
      worker.postMessage({ type }, [port2])
    } catch {
      finish(false)
    }
  })
}
export async function offlineReady() {
  try {
    const worker = navigator.serviceWorker?.controller
    return !!worker && worker.scriptURL === script() && (await contact(worker, 'status'))
  } catch {
    return false
  }
}
export async function prepare() {
  if (!window.isSecureContext || !navigator.serviceWorker) throw Error('unsupported')
  const deadline = AbortSignal.timeout(60000)
  const timedOut = new Promise<never>((_, reject) =>
    deadline.addEventListener('abort', () => reject(Error('timeout')), { once: true }),
  )
  await Promise.race([register(), timedOut])
}
async function register() {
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
  if (!(await contact(active.active, 'prepare'))) throw Error('cache')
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
