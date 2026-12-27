import { useEffect, useRef, useState } from 'react'
import { FileArchive, ArrowDown } from 'lucide-react'
import type { Track } from './project'
import type { Token, Plan } from './edl'
import { tr } from './i18n'
import { safeName, saveAs, message } from './Dialogs'

export function DeliveryButton({
  track,
  tokens,
  plan,
  disabled,
  onError,
}: {
  track: Track
  tokens: Token[]
  plan: Plan
  disabled: boolean
  onError: (msg: string) => void
}) {
  const controller = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => () => controller.current?.abort(), [])
  const download = async () => {
    if (controller.current || disabled) return
    const ac = (controller.current = new AbortController())
    setBusy(true)
    try {
      const { delivery } = await import('./delivery')
      const zip = await delivery(tokens, plan, ac.signal)
      ac.signal.throwIfAborted()
      saveAs(zip, safeName(track.title) + '-transcript.zip')
    } catch (e) {
      if (!ac.signal.aborted) onError(message(e))
    } finally {
      controller.current = null
      if (!ac.signal.aborted) setBusy(false)
    }
  }
  return (
    <button
      type="button"
      className="wc-linkrow wc-bundle"
      disabled={disabled || !plan.total || busy}
      onClick={download}
    >
      <FileArchive size={16} />
      {tr('文稿与字幕 ZIP', 'Transcript & captions ZIP')}
      <ArrowDown size={16} />
    </button>
  )
}
