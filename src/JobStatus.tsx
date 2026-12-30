import { LoaderCircle } from 'lucide-react'
import { tr } from './i18n'

type Props = { label: string; fraction?: number; cancel: () => void }

export function JobStatus({ label, fraction, cancel }: Props) {
  const value =
    fraction !== undefined && Number.isFinite(fraction) ? Math.max(0, Math.min(1, fraction)) : undefined
  return (
    <div className="job-status">
      <div className="wc-progress">
        <LoaderCircle size={17} aria-hidden className="spin" />
        <span role="status">{label}</span>
        {value !== undefined && <strong aria-hidden>{Math.floor(value * 100)}%</strong>}
        <progress aria-label={label} max={1} value={value} />
      </div>
      <button className="btn" onClick={cancel}>
        {tr('取消任务', 'Cancel job')}
      </button>
    </div>
  )
}
