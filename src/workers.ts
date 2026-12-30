type Options = { type: 'module' }
const loaders = new Map<string, string>()

// A background task started from a file follows only the content policy in the
// headers of that file, and hosts such as GitHub Pages send none. One started
// from memory inherits the policy of the page, so one line in memory loads the
// file. The name hides the browser's own class because Vite looks for exactly
// `new Worker(new URL('…', import.meta.url)` to find the files to build.
const Worker = function ({ href }: URL, options: Options) {
  let loader = loaders.get(href)
  if (!loader) {
    const line = new Blob([`import ${JSON.stringify(href)}`], { type: 'text/javascript' })
    loaders.set(href, (loader = URL.createObjectURL(line)))
  }
  return new globalThis.Worker(loader, options)
} as unknown as new (script: URL, options: Options) => globalThis.Worker

export const speechWorker = () =>
  new Worker(new URL('./localAsr.worker.ts', import.meta.url), { type: 'module' })
export const voiceWorker = () =>
  new Worker(new URL('./voicePrint.worker.ts', import.meta.url), { type: 'module' })
export const hashWorker = () =>
  new Worker(new URL('./mediaHash.worker.ts', import.meta.url), { type: 'module' })
export const mp3Worker = () => new Worker(new URL('./mp3.worker.ts', import.meta.url), { type: 'module' })
export const guardWorker = () =>
  new Worker(new URL('./guard.worker.ts', import.meta.url), { type: 'module' })
