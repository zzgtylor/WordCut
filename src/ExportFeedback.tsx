import { useState } from 'react'
import { tr } from './i18n'
import { canSubmit, feedbackSite, sendFeedback } from './submitFeedback'

export function ExportFeedback() {
  const [state, setState] = useState<'ready' | 'sending' | 'done' | 'error'>('ready')
  if (!canSubmit)
    return (
      <a
        href={location.hostname === 'zzgtylor.github.io' ? feedbackSite : './feedback.html'}
        target="_blank"
        rel="noreferrer"
      >
        {tr('反馈', 'Feedback')}
      </a>
    )
  if (state === 'done') return <span>{tr('感谢反馈', 'Thanks for your feedback')}</span>
  if (state === 'error')
    return (
      <a href="./feedback.html" target="_blank" rel="noreferrer">
        {tr('未确认，请打开反馈页', 'Unconfirmed · Feedback')}
      </a>
    )
  async function send(result: string) {
    if (state !== 'ready') return
    setState('sending')
    setState(
      (await sendFeedback({ task: 'export', device: 'other', length: '', result })) ? 'done' : 'error',
    )
  }
  return (
    <div className="export-feedback">
      <span>{tr('省时间了吗？点选匿名反馈', 'Saved time? Send an anonymous vote')}</span>
      {[
        ['ok', tr('是', 'Yes')],
        ['unsure', tr('一般', 'Unsure')],
        ['no', tr('否', 'No')],
      ].map(([id, title]) => (
        <button type="button" key={id} disabled={state === 'sending'} onClick={() => void send(id)}>
          {title}
        </button>
      ))}
    </div>
  )
}
