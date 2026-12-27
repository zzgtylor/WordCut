import type { PauseSettings } from './autoPause'
import { tr } from './i18n'
import './pauseSwitch.css'

export function PauseSwitch({
  enabled,
  change,
  pauses: { threshold, keep },
}: {
  enabled: boolean
  change: (value: boolean) => void
  pauses: PauseSettings
}) {
  const label = tr('删词时优化停顿', 'Auto-tighten pauses')
  const hint = tr(
    '只检查删词处的静音。合计超过 ' + threshold + ' 秒时，每处保留 ' + keep + ' 秒。',
    'Only at word deletions. When adjacent silence adds up to more than ' +
      threshold +
      ' s, keep ' +
      keep +
      ' s per gap.',
  )
  return (
    <label className="pause-switch" title={hint}>
      <input
        type="checkbox"
        aria-label={label}
        aria-description={hint}
        checked={enabled}
        onChange={(e) => change(e.target.checked)}
      />
      <span>{label}</span>
      <span className="pause-brief">{tr('优化停顿', 'Tighten gaps')}</span>
      <span className="pause-tiny">{tr('停顿', 'Gaps')}</span>
    </label>
  )
}
