type Message = { type: string }

/** Ask a worker one question and wait for its answer. Any `loading` message
 * restarts the time limit: a slow connection that keeps moving may take as
 * long as it needs. */
export function askWorker<Response extends Message>(
  worker: Worker,
  msg: Message,
  limit: number,
  signal: AbortSignal,
  loading?: (data: Extract<Response, { type: 'loading' }>) => void,
) {
  return new Promise<Exclude<Response, { type: 'loading' | 'error' }>>((resolve, reject) => {
    const abort = () => settle(() => reject(signal.reason))
    const fail = () => settle(() => reject(new Error('worker')))
    let timer = setTimeout(fail, limit)
    const settle = (finish: () => void) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      worker.onmessage = worker.onerror = worker.onmessageerror = null
      finish()
    }
    if (signal.aborted) return abort()
    signal.addEventListener('abort', abort, { once: true })
    worker.onmessage = ({ data }: MessageEvent<Response>) => {
      if (data.type === 'loading') {
        clearTimeout(timer)
        timer = setTimeout(fail, limit)
        loading?.(data as Extract<Response, { type: 'loading' }>)
      } else if (data.type === 'error') fail()
      else settle(() => resolve(data as Exclude<Response, { type: 'loading' | 'error' }>))
    }
    worker.onerror = (event) => {
      event.preventDefault()
      fail()
    }
    worker.onmessageerror = fail
    worker.postMessage(msg)
  })
}
