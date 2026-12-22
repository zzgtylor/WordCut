import { useEffect, useRef, useState } from 'react'
import { AudioWaveform, Square } from 'lucide-react'
import type { Cleanup } from './cleanTrack'
import type { Plan, Token } from './edl'
import { comparisonRange, finishedAudio } from './exportAudio'
import { tr } from './i18n'
import { createMixer } from './mix'
import type { Track } from './project'

export const noPause = (count: number) =>
  tr(
    `${count} 个素材里没有足够的停顿来测量底噪，未降噪。`,
    `Noise was not reduced in ${count} recording${count > 1 ? 's' : ''} without a long enough pause to measure it.`,
  )

/** Cleanup for the export, with a short comparison. The edit itself never changes. */
export function SoundOptions({
  track,
  tokens,
  plan,
  original,
  how,
  change,
  busy,
}: {
  track: Track
  tokens: Token[]
  plan: Plan
  original: boolean
  how: Cleanup
  change: (how: Cleanup) => void
  busy: boolean
}) {
  const [state, setState] = useState<'before' | 'after' | 'loading'>()
  const [note, setNote] = useState('')
  const stop = useRef<() => void>(undefined)
  const active = how.noise || how.loudness
  // Other options need another sound, and an export needs the computer.
  useEffect(() => {
    setNote('')
    return () => stop.current?.()
  }, [how, original, plan, busy])

  async function listen(clean: boolean) {
    stop.current?.()
    const controller = new AbortController()
    const { signal } = controller
    // Browsers only allow sound that starts with the click.
    const context = new AudioContext()
    const end = () => {
      if (signal.aborted) return
      controller.abort()
      void context.close().catch(() => {})
      setState(undefined)
    }
    stop.current = end
    setState('loading')
    setNote('')
    let sound: Awaited<ReturnType<typeof finishedAudio>> | undefined
    try {
      const wanted = clean ? how : { noise: false, loudness: false }
      sound = await finishedAudio(track, { tokens, plan }, original, wanted, signal)
      const mix = createMixer(sound.buffer, plan.clips)
      const range = comparisonRange(tokens, plan)
      const from = Math.round(range.start * mix.sampleRate)
      const to = Math.min(mix.length, Math.round(range.end * mix.sampleRate))
      const planes = await mix.read(from, to, signal)
      const data = context.createBuffer(planes.length, to - from, mix.sampleRate)
      planes.forEach((plane, c) => data.copyToChannel(plane as Float32Array<ArrayBuffer>, c))
      const node = context.createBufferSource()
      node.buffer = data
      node.connect(context.destination)
      node.onended = end
      node.start()
      setState(clean ? 'after' : 'before')
      if (sound.noisy) setNote(noPause(sound.noisy))
    } catch {
      if (signal.aborted) return
      end()
      setNote(tr('无法试听，请重试。', 'Could not play the comparison. Please retry.'))
    } finally {
      sound?.close()
    }
  }

  const option = (key: keyof Cleanup, label: string) => (
    <label>
      <input
        type="checkbox"
        disabled={busy}
        checked={how[key]}
        onChange={(e) => change({ ...how, [key]: e.target.checked })}
      />
      {label}
    </label>
  )
  return (
    <>
      {option('noise', tr('降低持续的底噪', 'Reduce steady background noise'))}
      {option('loudness', tr('把响度统一到 −16 LUFS', 'Even out the loudness at −16 LUFS'))}
      {active && (
        <div className="sound-compare">
          <button className="btn" disabled={busy || state === 'loading'} onClick={() => void listen(false)}>
            <AudioWaveform size={15} />
            {tr('试听处理前', 'Hear before')}
          </button>
          <button className="btn" disabled={busy || state === 'loading'} onClick={() => void listen(true)}>
            <AudioWaveform size={15} />
            {tr('试听处理后', 'Hear after')}
          </button>
          {state && (
            <button className="btn" onClick={() => stop.current?.()}>
              <Square size={13} />
              {tr('停止', 'Stop')}
            </button>
          )}
          <small role="status">
            {state === 'loading'
              ? tr('正在本机处理…', 'Working on this device…')
              : state === 'before'
                ? tr('正在播放处理前', 'Playing the sound before')
                : state === 'after'
                  ? tr('正在播放处理后', 'Playing the sound after')
                  : note ||
                    tr(
                      '只影响导出的声音，不改动原片和剪辑。能压低风扇、空调和电流声，去不掉回声、键盘声和别人说话。',
                      'Changes only the exported sound, not the recording or the edit. Lowers fans, air conditioning and hum. It cannot remove echo, typing or other voices.',
                    )}
          </small>
        </div>
      )}
    </>
  )
}
