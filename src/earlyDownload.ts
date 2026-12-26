import { modelFetch, releaseParts } from './modelParts'
import { useEffect, useRef, useState } from 'react'
import { modelPath, modelStatus, runtimeUrl, trackModel, type LocalModel } from './localModel'
import manifest from './localModels.json' with { type: 'json' }

const { models, runtime } = manifest
const PART = 8 * 1024 ** 2

/** Do not spend mobile data before somebody asks for a transcription. */
export function mayDownloadEarly() {
  type Connection = { saveData?: boolean; type?: string; effectiveType?: string }
  const { connection } = navigator as Navigator & { connection?: Connection }
  if (connection?.saveData || connection?.type === 'cellular' || /2g/.test(connection?.effectiveType ?? ''))
    return false
  return !(typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches)
}

/** Put the files of a model into the browser cache, where the recognizer looks
 * first. False if it did not work, or if nothing arrived for `idle` ms. Then
 * the recognizer downloads them itself. */
export async function downloadModel(
  model: LocalModel,
  status: (text: string) => void,
  signal: AbortSignal,
  base = document.baseURI,
  idle = 30000,
) {
  const request = new AbortController()
  const stop = () => request.abort(signal.reason)
  signal.addEventListener('abort', stop)
  let timer: ReturnType<typeof setTimeout> | undefined
  const waiting = (on: boolean) => {
    clearTimeout(timer)
    if (on) timer = setTimeout(() => request.abort(), idle)
  }
  try {
    signal.throwIfAborted()
    const cache = await caches.open('transformers-cache')
    const present = new Set((await cache.keys()).map((r) => r.url))
    const folder = modelPath(model, base) + models[model].name + '/'
    const files: { url: string; bytes?: number }[] = [
      { url: runtimeUrl(base), bytes: runtime.bytes },
      ...Object.keys(models[model].files).map((name) => ({ url: folder + name })),
    ]
    const missing = files.filter((f) => !present.has(f.url))
    if (!missing.length) return true
    const progress = trackModel(model, false, (data) => status(modelStatus(model, data)))
    for (const { url } of files.filter((f) => present.has(f.url)))
      progress(url, Number((await cache.match(url))?.headers.get('content-length')) || 0)
    for (const { url, bytes } of missing) {
      waiting(true)
      const response = await modelFetch(url, request.signal, () => waiting(true))
      if (!response.ok || !response.body) return false
      const expected =
        bytes ??
        (response.headers.has('content-encoding') ? undefined : response.headers.get('content-length'))
      const reader = response.body.getReader()
      // Large blobs can move to the disk, unlike one buffer for the whole model.
      const parts: Blob[] = []
      let recent: Uint8Array<ArrayBuffer>[] = []
      let size = 0,
        held = 0
      for (;;) {
        const { done, value } = await reader.read()
        signal.throwIfAborted()
        if (value) {
          waiting(true)
          recent.push(value)
          held += value.length
          size += value.length
          progress(url, size)
        }
        if (done || held >= PART) {
          parts.push(new Blob(recent))
          recent = []
          held = 0
        }
        if (done) break
      }
      waiting(false)
      if (expected != null && Number(expected) !== size) return false
      // The recognizer allocates its memory from this header.
      await cache.put(url, new Response(new Blob(parts), { headers: { 'content-length': String(size) } }))
      await releaseParts(url)
      signal.throwIfAborted()
    }
    return true
  } catch {
    return false
  } finally {
    waiting(false)
    signal.removeEventListener('abort', stop)
  }
}

/** Wait for a running download and pass its progress on. Cancelling ends only the waiting. */
export async function downloadEnd(
  running: { ready: Promise<boolean>; text: string },
  status: (text: string) => void,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  const show = () => running.text && status(running.text)
  show()
  const timer = setInterval(show, 250)
  let cancel: (() => void) | undefined
  try {
    await Promise.race([
      running.ready,
      new Promise((_, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener('abort', cancel, { once: true })
      }),
    ])
  } finally {
    clearInterval(timer)
    if (cancel) signal.removeEventListener('abort', cancel)
  }
}

/** Start with the download while the user still looks at the options. */
export function useEarlyDownload(model: LocalModel | undefined) {
  const [state, setState] = useState<{ model: LocalModel; text: string; done?: boolean }>()
  const job = useRef<{ stop: () => void; ready: Promise<boolean>; text: string }>(undefined)
  useEffect(() => {
    if (!model || !mayDownloadEarly()) return
    const controller = new AbortController()
    const { signal } = controller
    const current = {
      text: '',
      stop() {
        controller.abort()
        setState(undefined)
      },
      ready: downloadModel(
        model,
        (text) => {
          if (signal.aborted) return
          current.text = text
          setState({ model, text })
        },
        signal,
      ).then((done) => {
        if (!signal.aborted) setState(done ? { model, text: '', done } : undefined)
        return done
      }),
    }
    job.current = current
    return () => {
      controller.abort()
      job.current = undefined
      setState(undefined)
    }
  }, [model])
  return {
    text: state?.model === model ? state?.text : undefined,
    done: state?.model === model && !!state?.done,
    stop: () => job.current?.stop(),
    /** Never download a file twice. Continue when the running download ends. */
    async wait(status: (text: string) => void, signal: AbortSignal) {
      if (job.current) await downloadEnd(job.current, status, signal)
    },
  }
}
