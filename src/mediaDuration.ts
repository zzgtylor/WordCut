/** A metadata-only hint. The remote decoder still validates every uploaded source. */
export async function mediaDuration(
  file: File,
  signal: AbortSignal,
  element: HTMLMediaElement = document.createElement('video'),
  timeoutMs = 2500,
): Promise<number | undefined> {
  if (signal.aborted) return
  let url: string | undefined
  try {
    url = URL.createObjectURL(file)
    return await new Promise<number | undefined>((resolve) => {
      const finish = () => {
        clearTimeout(timer)
        element.removeEventListener('loadedmetadata', ready)
        element.removeEventListener('error', finish)
        signal.removeEventListener('abort', finish)
        resolve(seconds)
      }
      let seconds: number | undefined
      const ready = () => {
        const duration = element.duration
        if (Number.isFinite(duration) && duration > 0) seconds = duration
        finish()
      }
      const timer = setTimeout(finish, timeoutMs)
      signal.addEventListener('abort', finish, { once: true })
      element.addEventListener('loadedmetadata', ready, { once: true })
      element.addEventListener('error', finish, { once: true })
      try {
        element.preload = 'metadata'
        element.src = url!
      } catch {
        finish()
      }
    })
  } catch {
    return
  } finally {
    if (url) {
      URL.revokeObjectURL(url)
      element.removeAttribute('src')
      element.load()
    }
  }
}
