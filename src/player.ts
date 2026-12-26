import { useEffect, useRef, useState } from 'react'
import { editedAt, sourceAt, type Plan } from './edl'
import { createMixer } from './mix'
import type { AudioSource } from './source'
import { tr } from './i18n'
import { watchPlaybackClock, watchPlaybackRead } from './playbackClock'

let context: AudioContext | undefined
function audio() {
  if (!context || context.state === 'closed') context = new AudioContext()
  return context
}

interface Block {
  node: AudioBufferSourceNode
  when: number
  until: number
  frame: number
}
type Session = { stop: () => void; time: () => number; out: GainNode }

/**
 * Preview uses the same bounded PCM reader and crossfade law as the encoders.
 * AudioContext.currentTime controls transitions. On a slow read, the playhead
 * waits at the queued edge instead of jumping past audio that was never heard.
 */
export function usePlayer(buffer: AudioSource, plan: Plan, notify: (s: string) => void) {
  const [playing, setPlaying] = useState(false)
  const [source, setSource] = useState(0)
  const [rate, setRate] = useState(1)
  const [volume, setVolume] = useState(0.85)
  const session = useRef<Session | null>(null)
  function halt() {
    session.current?.stop()
    session.current = null
  }
  // React's display time is throttled. Transport commands need the live
  // playhead before play() stops the old session and discards its queue.
  const position = () => session.current?.time() ?? source
  function pause() {
    if (session.current) setSource(position())
    halt()
    setPlaying(false)
  }
  useEffect(() => () => halt(), [])
  useEffect(() => {
    if (session.current) session.current.out.gain.value = volume
  }, [volume])
  function play(from = source, speed = rate, next = plan, repeat = false, ended?: () => void) {
    halt()
    if (!next.total) {
      setPlaying(false)
      notify(tr('所有内容都已剪去，请先恢复片段。', 'All audio has been cut. Restore some clips first.'))
      return
    }
    let ctx: AudioContext
    let mix: ReturnType<typeof createMixer>
    try {
      mix = createMixer(buffer, next.clips)
      ctx = audio()
    } catch {
      setPlaying(false)
      notify(
        tr(
          '无法开始播放，请检查音频及浏览器设置。',
          'Cannot start playback. Check the recording and browser settings.',
        ),
      )
      return
    }
    // Only a bounded seam preview can use a single looping Web Audio node.
    const looping = repeat && mix.length <= mix.sampleRate * 6 + 1
    const output = ctx.createGain()
    output.gain.value = volume
    output.connect(ctx.destination)
    const controller = new AbortController()
    const { signal } = controller
    const queue: Block[] = []
    const sr = mix.sampleRate
    let cursor = Math.round(editedAt(next, from) * sr)
    if (cursor >= mix.length || looping) cursor = 0
    let scheduledUntil = 0,
      animation = 0,
      timer = 0
    let lastUpdate = -100
    let filling = false,
      first = true
    function current() {
      const now = ctx.currentTime
      for (const b of queue) {
        if (now < b.until) {
          const elapsed = Math.max(0, now - b.when) * speed
          return looping ? elapsed % (mix.length / sr) : b.frame / sr + elapsed
        }
      }
      return cursor / sr
    }
    const run: Session = {
      time: () => sourceAt(next, current()),
      out: output,
      stop() {
        controller.abort()
        cancelAnimationFrame(animation)
        window.clearInterval(timer)
        for (const { node } of queue) {
          node.onended = null
          node.stop()
          node.disconnect()
        }
        queue.length = 0
        output.disconnect()
      },
    }
    const finished = () => {
      if (signal.aborted) return
      setSource(next.clips.at(-1)!.end)
      halt()
      setPlaying(false)
      ended?.()
    }
    function failed(expired = false) {
      if (signal.aborted) return
      if (expired) controller.abort(new DOMException('Audio read stalled', 'TimeoutError'))
      pause()
      notify(
        tr(
          '音频播放中断，无法读取下一段。请重试，若仍不行请重新打开录音。',
          'Playback interrupted. Could not read the next audio block. Retry or reopen the recording.',
        ),
      )
    }
    async function schedule() {
      if (filling || signal.aborted) return
      filling = true
      try {
        while (cursor < mix.length && scheduledUntil < ctx.currentTime + 5) {
          const end = looping
            ? mix.length
            : Math.min(mix.length, cursor + Math.ceil(sr * speed * (first ? 0.25 : 1)))
          const pcm = await mix.read(cursor, end, signal)
          if (signal.aborted) return
          const block = ctx.createBuffer(mix.numberOfChannels, end - cursor, sr)
          pcm.forEach((data, ch) => block.getChannelData(ch).set(data))
          const node = ctx.createBufferSource()
          node.buffer = block
          node.loop = looping
          node.playbackRate.value = speed
          node.connect(output)
          const when = Math.max(ctx.currentTime + 0.01, scheduledUntil)
          scheduledUntil = looping ? Infinity : when + block.duration / speed
          const item = { node, when, until: scheduledUntil, frame: cursor }
          queue.push(item)
          node.onended = () => {
            node.disconnect()
            const pos = queue.indexOf(item)
            if (pos >= 0) queue.splice(pos, 1)
            if (!queue.length && cursor === mix.length) finished()
            else void schedule()
          }
          node.start(when)
          cursor = end
          first = false
        }
      } catch {
        failed()
      } finally {
        filling = false
      }
    }
    const frame = (time: number) => {
      if (signal.aborted) return
      if (time - lastUpdate >= 30) {
        setSource(run.time())
        lastUpdate = time
      }
      animation = requestAnimationFrame(frame)
    }
    session.current = run
    setPlaying(true)
    setSource(run.time())
    animation = requestAnimationFrame(frame)
    function unavailable() {
      if (signal.aborted) return
      pause()
      notify(
        tr(
          '音频播放已停止。请检查音频输出和浏览器播放权限，然后重试。',
          'Playback stopped. Check your audio output and browser playback permissions, then retry.',
        ),
      )
    }
    const stalled = watchPlaybackClock()
    const starved = watchPlaybackRead()
    document.addEventListener(
      'visibilitychange',
      () => {
        stalled(0, 0, false)
        starved(0, 0, false)
      },
      { signal },
    )
    timer = window.setInterval(() => {
      if (signal.aborted) return
      const now = performance.now()
      if (stalled(ctx.currentTime, now, queue.length > 0 && !document.hidden)) {
        unavailable()
        return
      }
      if (starved(cursor, now, filling && cursor < mix.length && !queue.length && !document.hidden)) {
        failed(true)
        return
      }
      void schedule()
    }, 500)
    void ctx.resume().catch(unavailable)
    void schedule()
  }
  function seek(time: number) {
    const to = Math.max(0, Math.min(buffer.duration, time))
    if (playing && editedAt(plan, to) < plan.total - 0.00001) play(to)
    else {
      halt()
      setPlaying(false)
      setSource(to)
    }
  }
  return {
    playing,
    source,
    pause,
    seek,
    play,
    volume,
    setVolume,
    rate,
    toggle: () => (playing ? pause() : play()),
    jump: (d: number) => seek(sourceAt(plan, Math.max(0, editedAt(plan, position()) + d))),
    changeRate: (v: number) => {
      setRate(v)
      if (playing) play(position(), v)
    },
    changePlan: (next: Plan) => {
      if (playing) play(position(), rate, next)
    },
  }
}
export type Player = ReturnType<typeof usePlayer>
