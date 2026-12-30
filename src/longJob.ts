import { LIMIT, MEDIA_SECONDS } from './cloudProtocol'
// Missing metadata cannot safely be sent to a renderer with a five-minute cap.
export function chooseLong(bytes: number, duration?: number) {
  return (
    bytes > 0 &&
    (bytes > LIMIT || !Number.isFinite(duration) || !duration || duration < 0 || duration > MEDIA_SECONDS)
  )
}
