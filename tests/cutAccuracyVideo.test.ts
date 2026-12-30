import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  AudioSample,
  AudioSampleSink,
  AudioSampleSource,
  BlobSource,
  BufferTarget,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Input,
  MP4,
  MovOutputFormat,
  Mp4OutputFormat,
  Output,
  QTFF,
  VideoSample,
} from 'mediabunny'
import { movieFrames, MAX_VFR_STEPS } from '../src/videoExport'
import { mappedCue, previewCue, resolveCutEdgeFrame } from '../src/videoSync'
import { sourceFrames, videoClock, videoSettings } from '../src/videoSettings'
import { timelineXml } from '../src/exports'
import { createRenderEngine } from '../src/remoteRender'
import { remoteEdit } from '../src/cloudClient'
import { toBase64 } from '../src/cloudProtocol'
import { createMixer } from '../src/mix'
import { buildPlan, sourceAt, tokenize, type Clip, type Plan } from '../src/edl'
import { frameAt, recordingRate, type Rate } from '../src/frameRate'
import { fromTrack, join, renderTrack } from '../src/sequence'
import type { Track } from '../src/project'
import type { AudioSource } from '../src/source'

type VfrPacket = { index: number; timestamp: number; duration: number }

function linearRegressionSlope(xs: readonly number[], ys: readonly number[]): number {
  assert.equal(xs.length, ys.length)
  const n = xs.length
  const meanX = xs.reduce((s, v) => s + v, 0) / n
  const meanY = ys.reduce((s, v) => s + v, 0) / n
  let num = 0
  let den = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX
    num += dx * (ys[i] - meanY)
    den += dx * dx
  }
  return den === 0 ? 0 : num / den
}

function isMidpointDeleted(mid: number, cuts: readonly { start: number; end: number }[]): boolean {
  return cuts.some((c) => mid >= c.start - 1e-7 && mid < c.end - 1e-7)
}

function makeTaggedSample(
  timestamp: number,
  duration: number,
  packetIndex: number,
  cuts: readonly { start: number; end: number }[],
): VideoSample {
  const mid = timestamp + duration / 2
  const deleted = isMidpointDeleted(mid, cuts)
  // 235 + magenta chroma (200, 212) = deleted frame sentinel;
  // 32..211 + neutral chroma (128, 128) = unique retained frame ID (never 16 black, never 235 deleted).
  const luma = deleted ? 235 : 32 + (packetIndex % 180)
  const data = new Uint8Array(6)
  data.fill(luma, 0, 4)
  data[4] = deleted ? 200 : 128
  data[5] = deleted ? 212 : 128
  return new VideoSample(data, {
    format: 'I420',
    codedWidth: 2,
    codedHeight: 2,
    timestamp,
    duration,
  })
}

/** Build a deterministic VFR packet schedule containing 3-5 consecutive 12 ms jitter bursts
 * right around every cut boundary plus 90 ms screen-capture holds and normal packets. */
function buildBurstyVfrSchedule(
  duration: number,
  cuts: readonly { start: number; end: number }[],
  shift = 0,
): VfrPacket[] {
  const starts: number[] = [shift]
  let t = shift
  let step = 0
  while (t < duration - 1e-6) {
    const nearCutEdge = cuts.some(
      (c) => Math.abs(t - c.start) < 0.065 || Math.abs(t - c.end) < 0.065,
    )
    const dt = nearCutEdge ? 0.012 : step % 5 === 2 ? 0.09 : 0.032
    t = Math.min(duration, +(t + dt).toFixed(6))
    if (t > starts.at(-1)! + 1e-7) starts.push(t)
    step++
  }
  const packets: VfrPacket[] = []
  for (let i = 0; i < starts.length - 1; i++) {
    packets.push({
      index: i,
      timestamp: starts[i],
      duration: +(starts[i + 1] - starts[i]).toFixed(6),
    })
  }
  return packets
}

function packetAtTime(
  packets: readonly VfrPacket[],
  time: number,
  durationOverride?: (pkt: VfrPacket) => number,
): VfrPacket {
  let lo = 0
  let hi = packets.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (packets[mid].timestamp <= time + 1e-9) lo = mid + 1
    else hi = mid
  }
  const chosen = packets[Math.max(0, lo - 1)]
  return durationOverride ? { ...chosen, duration: durationOverride(chosen) } : chosen
}

function makeMemoryPcmSource(
  samples: Float32Array,
  sampleRate = 48000,
): AudioSource {
  return {
    sampleRate,
    numberOfChannels: 1,
    length: samples.length,
    duration: samples.length / sampleRate,
    peaks: new Float32Array(64),
    async read(start, end) {
      const s = Math.max(0, Math.min(samples.length, start))
      const e = Math.max(s, Math.min(samples.length, end))
      return [samples.slice(s, e)]
    },
  }
}

function parseFcpxmlRationalSeconds(expr: string): { num: number; den: number } {
  assert.ok(expr.endsWith('s'), `expected FCPXML rational time ending in s, got ${expr}`)
  const body = expr.slice(0, -1)
  if (!body.includes('/')) return { num: Number(body), den: 1 }
  const [n, d] = body.split('/').map(Number)
  return { num: n, den: d }
}

function fcpxmlTimeToFrames(expr: string, rate: Rate): number {
  const { num, den } = parseFcpxmlRationalSeconds(expr)
  const frames = (num * rate.numerator) / (den * rate.denominator)
  assert.ok(Math.abs(frames - Math.round(frames)) < 1e-6, `non-integer FCPXML frame ${expr}`)
  return Math.round(frames)
}

test('previewCue tolerates 120-cut IEEE-754 float boundary drift while preserving 3-arg continuous target behavior', () => {
  const clips: Clip[] = []
  const cuts: { start: number; end: number }[] = []
  let cursor = 0
  let deleted = 0
  for (let i = 0; i <= 120; i++) {
    const len = 0.13 + (i % 7) * 0.017
    clips.push({ start: cursor, end: cursor + len, offset: cursor - deleted })
    cursor += len
    if (i < 120) {
      const cutLen = 0.09 + (i % 5) * 0.013
      cuts.push({ start: cursor, end: cursor + cutLen })
      cursor += cutLen
      deleted += cutLen
    }
  }
  const plan: Plan = { clips, cuts, total: cursor - deleted }

  // Across all 120 cuts, both mid-cut source queries and sub-nanosecond float drift
  // before clip.offset must resolve cleanly to clips[i + 1], never clips[i]'s tail.
  for (let i = 0; i < cuts.length; i++) {
    const midCut = (cuts[i].start + cuts[i].end) / 2
    const atCut = previewCue(plan, midCut)
    assert.ok(atCut)
    assert.equal(atCut.clip, clips[i + 1], `cut ${i} mid-cut fell back to previous clip tail`)
    assert.ok(Math.abs(atCut.target - clips[i + 1].start) < 1e-9)

    const driftedSource = sourceAt(plan, clips[i + 1].offset - 1e-13)
    const driftedCue = previewCue(plan, driftedSource)
    assert.ok(driftedCue)
    assert.equal(driftedCue.clip, clips[i + 1], `cut ${i} 1e-13 float drift selected previous clip`)
  }

  // 3-arg previewCue(plan, source, picture) without fps keeps exact continuous target compatibility.
  const subFramePlan: Plan = {
    total: 8.58,
    cuts: [{ start: 1.85, end: 3.27 }],
    clips: [
      { start: 0, end: 1.85, offset: 0 },
      { start: 3.27, end: 10, offset: 1.85 },
    ],
  }
  assert.equal(previewCue(subFramePlan, 1.845)?.target, 1.845)
  assert.equal(previewCue(subFramePlan, 2.5)?.target, 3.27)
})

test('Test Gate 1: Color/Luma-tagged deleted-frame differential zero-leak & zero-black-flash oracle across CFR, NTSC, and multi-packet VFR', async () => {
  assert.equal(MAX_VFR_STEPS, 6)

  // Part A: CFR (25, 30) and NTSC (29.97, 23.976) with sub-frame multi-cut boundaries
  for (const fps of [25, 30, 29.97, 23.976]) {
    const duration = 6.4
    const rawWords = [
      { speaker: 'A', text: 'keep0', start: 0, end: 0.913 },
      { speaker: 'A', text: 'cut0', start: 0.913, end: 1.487 },
      { speaker: 'A', text: 'keep1', start: 1.487, end: 2.631 },
      { speaker: 'A', text: 'cut1', start: 2.631, end: 3.419 },
      { speaker: 'A', text: 'keep2', start: 3.419, end: 4.558 },
      { speaker: 'A', text: 'cut2', start: 4.558, end: 5.293 },
      { speaker: 'A', text: 'keep3', start: 5.293, end: duration },
    ]
    const tokens = tokenize(rawWords, duration)
    tokens[1].deleted = tokens[3].deleted = tokens[5].deleted = true
    const plan = buildPlan(tokens, duration)
    const settings = videoSettings({ width: 1920, height: 1080, fps })
    const effFps = settings.fps
    const clock = videoClock(plan, duration, settings, 0)

    const sink = {
      async *samplesAtTimestamps(times: Iterable<number>) {
        for (const t of times) {
          const idx = Math.floor(t * effFps + 1e-7)
          yield makeTaggedSample(idx / effFps, 1 / effFps, idx, plan.cuts)
        }
      },
      async getSample(t: number) {
        const idx = Math.floor(t * effFps + 1e-7)
        return makeTaggedSample(idx / effFps, 1 / effFps, idx, plan.cuts)
      },
    }

    let count = 0
    for await (const frame of movieFrames(sink, clock, { start: 0, end: duration }, 2, 2)) {
      const pixels = new Uint8Array(6)
      await frame.copyTo(pixels)
      frame.close()
      assert.notEqual(pixels[0], 235, `deleted frame leaked at ${fps} fps output frame ${count}`)
      assert.notEqual(pixels[0], 16, `spurious black frame at ${fps} fps output frame ${count}`)
      assert.equal(pixels[4], 128)
      assert.equal(pixels[5], 128)
      count++
    }
    assert.equal(count, clock.length)
  }

  // Part B: Multi-packet bursty VFR (12 ms bursts + 90 ms holds + track offset, including
  // 3-4 step early preroll jitter before bounds.start AND 3-4 step late B-frame duration jitter near bounds.end)
  for (const shift of [0, 0.015]) {
    const duration = 5.0
    const tokens = tokenize(
      [
        { speaker: 'A', text: 'w0', start: shift, end: 0.842 },
        { speaker: 'A', text: 'del0', start: 0.842, end: 1.536 },
        { speaker: 'A', text: 'w1', start: 1.536, end: 2.418 },
        { speaker: 'A', text: 'del1', start: 2.418, end: 3.224 },
        { speaker: 'A', text: 'w2', start: 3.224, end: 4.112 },
        { speaker: 'A', text: 'del2', start: 4.112, end: 4.468 },
        { speaker: 'A', text: 'w3', start: 4.468, end: duration },
      ],
      duration,
    )
    if (shift > 0) tokens[0].deleted = true // cut [0, shift) when shift > 0? Keep speech inside picture range:
    tokens[0].deleted = false
    const delIndices = tokens
      .map((tk, idx) => (tk.text.startsWith('del') ? idx : -1))
      .filter((idx) => idx >= 0)
    for (const idx of delIndices) tokens[idx].deleted = true

    const plan = buildPlan(tokens, duration)
    const packets = buildBurstyVfrSchedule(duration, plan.cuts, shift)
    const settings = videoSettings({ width: 1920, height: 1080, fps: 29.97 })
    const clock = videoClock(plan, duration, settings, 0)
    const range = { start: shift, end: duration }

    // Simulate real VFR container with:
    // (1) batch decoder preroll returning 36 ms early into 12 ms jitter bursts at clip starts, and
    // (2) B-frame reordered chunk durations (65 ms) on 12 ms packets near clip ends so 3-4 steps are required on BOTH edges.
    const resolveVfrSample = (queryTime: number, batchDecode: boolean) => {
      const effectiveQuery = batchDecode ? Math.max(shift, queryTime - 0.036) : queryTime
      const pkt = packetAtTime(packets, effectiveQuery, (p) => {
        const nearCutStart = plan.cuts.some((c) => p.timestamp < c.start && c.start - p.timestamp < 0.042)
        return nearCutStart ? 0.065 : p.duration
      })
      return makeTaggedSample(pkt.timestamp, pkt.duration, pkt.index, plan.cuts)
    }

    const vfrSink = {
      async *samplesAtTimestamps(times: Iterable<number>) {
        for (const t of times) yield resolveVfrSample(t, true)
      },
      async getSample(t: number) {
        return resolveVfrSample(t, false)
      },
    }

    let count = 0
    let visibleCount = 0
    for await (const frame of movieFrames(vfrSink, clock, range, 2, 2)) {
      const pixels = new Uint8Array(6)
      await frame.copyTo(pixels)
      const outTime = frame.timestamp
      frame.close()
      if (outTime >= shift && outTime < duration) {
        assert.notEqual(pixels[0], 235, `VFR deleted frame leaked at shift=${shift} frame ${count}`)
        assert.notEqual(pixels[0], 16, `VFR spurious black flash at shift=${shift} frame ${count}`)
        visibleCount++
      }
      count++
    }
    assert.equal(count, clock.length)
    assert.ok(visibleCount > 40)
  }

  // Part C: Container-demuxed VFR packets from a real mediabunny MOV container + monotone non-reversal check
  const beforeBytes = await readFile('public/examples/before.mp4')
  const seedInput = new Input({ formats: [MP4], source: new BlobSource(new Blob([beforeBytes])) })
  const seedTrack = (await seedInput.getPrimaryVideoTrack())!
  const keyPacket = (await new EncodedPacketSink(seedTrack).getFirstKeyPacket())!
  const decoderConfig = (await seedTrack.getDecoderConfig())!
  seedInput.dispose()

  const vfrCuts = [
    { start: 0.42, end: 0.88 },
    { start: 1.35, end: 1.79 },
  ]
  const rawSchedule = buildBurstyVfrSchedule(2.4, vfrCuts, 0)
  const vfrOut = new Output({ format: new MovOutputFormat(), target: new BufferTarget() })
  const vfrVideoSrc = new EncodedVideoPacketSource('avc')
  vfrOut.addVideoTrack(vfrVideoSrc, { frameRate: 30 })
  await vfrOut.start()
  for (const pkt of rawSchedule) {
    await vfrVideoSrc.add(
      keyPacket.clone({ timestamp: pkt.timestamp, duration: pkt.duration }),
      { decoderConfig },
    )
  }
  await vfrOut.finalize()

  const demuxVfrInput = new Input({
    formats: [QTFF],
    source: new BlobSource(new Blob([vfrOut.target.buffer!])),
  })
  const demuxVfrTrack = (await demuxVfrInput.getPrimaryVideoTrack())!
  const demuxedPackets: VfrPacket[] = []
  let pktIdx = 0
  for await (const p of new EncodedPacketSink(demuxVfrTrack).packets()) {
    demuxedPackets.push({ index: pktIdx++, timestamp: p.timestamp, duration: p.duration })
  }
  demuxVfrInput.dispose()
  assert.equal(demuxedPackets.length, rawSchedule.length)

  const containerPlan: Plan = {
    total: 2.4 - (0.88 - 0.42) - (1.79 - 1.35),
    cuts: vfrCuts,
    clips: [
      { start: 0, end: 0.42, offset: 0 },
      { start: 0.88, end: 1.35, offset: 0.42 },
      { start: 1.79, end: 2.4, offset: 0.89 },
    ],
  }
  const containerClock = videoClock(
    containerPlan,
    2.4,
    videoSettings({ width: 1920, height: 1080, fps: 30 }),
    0,
  )
  const containerSink = {
    async *samplesAtTimestamps(times: Iterable<number>) {
      for (const t of times) {
        const pkt = packetAtTime(demuxedPackets, Math.max(0, t - 0.036))
        yield makeTaggedSample(pkt.timestamp, pkt.duration, pkt.index, vfrCuts)
      }
    },
    async getSample(t: number) {
      const pkt = packetAtTime(demuxedPackets, t)
      return makeTaggedSample(pkt.timestamp, pkt.duration, pkt.index, vfrCuts)
    },
  }
  for await (const frame of movieFrames(containerSink, containerClock, { start: 0, end: 2.4 }, 2, 2)) {
    const pixels = new Uint8Array(6)
    await frame.copyTo(pixels)
    frame.close()
    assert.notEqual(pixels[0], 235, 'demuxed VFR container leaked a deleted packet')
    assert.notEqual(pixels[0], 16, 'demuxed VFR container flashed a spurious black frame')
  }

  // Monotone non-reversal guard: when an entire kept window [0.50, 0.52) is straddled by two deleted packets
  // [0.40, 0.50) (mid 0.45 < 0.50, early) and [0.50, 0.70) (mid 0.60 >= 0.52, late), movieFrames must stop
  // immediately without reversing direction (no ping-pong) and emit clean black (16), never 235.
  let getSampleCalls = 0
  const straddlePackets: VfrPacket[] = [
    { index: 0, timestamp: 0.4, duration: 0.1 },
    { index: 1, timestamp: 0.5, duration: 0.2 },
  ]
  const straddleClock = {
    length: 1,
    *timestamps() {
      yield 0.49
    },
    window: () => ({ start: 0.5, end: 0.52 }),
  }
  const straddleSink = {
    async *samplesAtTimestamps() {
      yield makeTaggedSample(0.4, 0.1, 0, [{ start: 0, end: 0.5 }, { start: 0.52, end: 1 }])
    },
    async getSample(t: number) {
      getSampleCalls++
      const pkt = packetAtTime(straddlePackets, t)
      return makeTaggedSample(pkt.timestamp, pkt.duration, pkt.index, [
        { start: 0, end: 0.5 },
        { start: 0.52, end: 1 },
      ])
    },
  }
  const straddleOut: number[] = []
  for await (const frame of movieFrames(straddleSink, straddleClock, { start: 0, end: 1 }, 2, 2)) {
    const pixels = new Uint8Array(6)
    await frame.copyTo(pixels)
    frame.close()
    straddleOut.push(pixels[0])
  }
  assert.deepEqual(straddleOut, [16])
  assert.equal(getSampleCalls, 1, 'direction flip must terminate immediately without ping-pong')
})

test('Prototype Experiment 3 (Options 3A vs 3B vs 3C) & Product Choice #2 pre-articulation hold trade-off benchmark', async () => {
  const rates = [25, 29.97, 23.976]
  let option3ABlackFlashes = 0
  let option3APreviewDeletedLeaks = 0
  let option3BBlackFlashes = 0
  let option3BDeletedLeaks = 0
  let option3CBlackFlashes = 0
  let option3CDeletedLeaks = 0
  let option3BLipFlapFrames = 0
  let option3CLipFlapSuppressed = 0
  let option3CTotalHoldMs = 0
  let option3CCutEdges = 0

  for (const fps of rates) {
    const rate = recordingRate(fps)
    const effFps = rate.numerator / rate.denominator
    const frameDur = 1 / effFps
    const duration = 30
    // 20 cuts whose boundaries deliberately split source frames (0.25 frame into deleted frame at start,
    // 0.75 frame into deleted frame at end) so boundary frame midpoints lie strictly inside plan.cuts!
    const clips: Clip[] = []
    const cuts: { start: number; end: number }[] = []
    let cursorFrame = 0
    let editedTotal = 0
    for (let c = 0; c < 20; c++) {
      const keepStart = cursorFrame === 0 ? 0 : (cursorFrame - 0.25) * frameDur
      const keepEnd = (cursorFrame + 18 + 0.25) * frameDur
      clips.push({ start: keepStart, end: keepEnd, offset: editedTotal })
      editedTotal += keepEnd - keepStart
      const cutEndFrame = cursorFrame + 28
      cuts.push({ start: keepEnd, end: (cutEndFrame - 0.25) * frameDur })
      cursorFrame = cutEndFrame
    }
    const finalStart = (cursorFrame - 0.25) * frameDur
    clips.push({ start: finalStart, end: duration, offset: editedTotal })
    editedTotal += duration - finalStart
    const plan: Plan = { clips, cuts, total: editedTotal }

    const packets = buildBurstyVfrSchedule(duration, cuts, 0)
    const settings = videoSettings({ width: 1920, height: 1080, fps })
    const clock = videoClock(plan, duration, settings, 0)
    const makeSink = () => ({
      async *samplesAtTimestamps(times: Iterable<number>) {
        for (const t of times) {
          const pkt = packetAtTime(packets, Math.max(0, t - 0.036))
          yield makeTaggedSample(pkt.timestamp, pkt.duration, pkt.index, cuts)
        }
      },
      async getSample(t: number) {
        const pkt = packetAtTime(packets, t)
        return makeTaggedSample(pkt.timestamp, pkt.duration, pkt.index, cuts)
      },
    })

    // Option 3A: 1-attempt VFR seek + unclamped previewCue
    for await (const frame of movieFrames(
      makeSink(),
      clock,
      { start: 0, end: duration },
      2,
      2,
      undefined,
      undefined,
      1,
    )) {
      const px = new Uint8Array(6)
      await frame.copyTo(px)
      frame.close()
      if (px[0] === 16) option3ABlackFlashes++
    }

    // Option 3B & 3C MP4 VFR seek (MAX_VFR_STEPS = 6)
    for await (const frame of movieFrames(makeSink(), clock, { start: 0, end: duration }, 2, 2)) {
      const px = new Uint8Array(6)
      await frame.copyTo(px)
      frame.close()
      if (px[0] === 16) {
        option3BBlackFlashes++
        option3CBlackFlashes++
      }
      if (px[0] === 235) {
        option3BDeletedLeaks++
        option3CDeletedLeaks++
      }
    }

    // Compare preview cut-edge resolution across all clips & cut edges:
    const mockTrack = {
      duration,
      video: { width: 1920, height: 1080, fps },
    } as Track

    for (let i = 0; i < clips.length; i++) {
      const clip = clips[i]
      const beforeCut = i < clips.length - 1
      const afterCut = i > 0
      // Tag the final retained frame right before each deleted word cut as containing pre-articulation lip opening
      const outgoingPreArticulationFrame = frameAt(clip.end, rate, true) - 1

      for (const probe of [clip.start + 1e-5, clip.end - 1e-5]) {
        // 3A: unclamped 3-arg previewCue
        const cue3A = previewCue(plan, probe)!
        const frame3A = Math.floor((cue3A.target * rate.numerator) / rate.denominator)
        if (isMidpointDeleted((frame3A + 0.5) / effFps, cuts)) option3APreviewDeletedLeaks++

        // 3B: default mappedCue / resolveCutEdgeFrame (visualLeadGuardFrames: 0)
        const cue3B = mappedCue(mockTrack, plan, probe)!
        const frame3B = Math.floor((cue3B.target * rate.numerator) / rate.denominator)
        if (isMidpointDeleted((frame3B + 0.5) / effFps, cuts)) option3BDeletedLeaks++

        const edge3B = resolveCutEdgeFrame(clip, probe, {
          fps,
          duration,
          hasCuts: true,
          beforeCut,
          afterCut,
        })
        assert.equal(edge3B.guarded, false)
        assert.equal(edge3B.frame, frame3B)

        // 3C: resolveCutEdgeFrame with visualLeadGuardFrames: 1
        const edge3C = resolveCutEdgeFrame(clip, probe, {
          fps,
          duration,
          hasCuts: true,
          beforeCut,
          afterCut,
          visualLeadGuardFrames: 1,
        })
        assert.ok(edge3C.frame !== null)
        if (isMidpointDeleted((edge3C.frame + 0.5) / effFps, cuts)) option3CDeletedLeaks++

        if (beforeCut && probe > clip.end - 1e-4) {
          option3CCutEdges++
          if (edge3B.frame === outgoingPreArticulationFrame) option3BLipFlapFrames++
          if (edge3C.frame === outgoingPreArticulationFrame - 1 && edge3C.guarded) {
            option3CLipFlapSuppressed++
            option3CTotalHoldMs += 1000 / effFps
          }
        }
      }
    }
  }

  assert.ok(option3ABlackFlashes > 0, 'baseline 3A should exhibit VFR black-frame flashes')
  assert.ok(option3APreviewDeletedLeaks > 0, 'baseline 3A should exhibit preview cut-edge deleted-frame leaks')
  assert.equal(option3BBlackFlashes, 0)
  assert.equal(option3BDeletedLeaks, 0)
  assert.equal(option3CBlackFlashes, 0)
  assert.equal(option3CDeletedLeaks, 0)
  assert.equal(option3BLipFlapFrames, option3CCutEdges)
  assert.equal(option3CLipFlapSuppressed, option3CCutEdges)
  const avgHoldMs = option3CTotalHoldMs / option3CCutEdges
  assert.ok(avgHoldMs >= 33 && avgHoldMs <= 42)
})

test('Test Gate 2: 120-cut container Mux -> Demux round-trip A/V sync oracle across CFR 25, NTSC 29.97, and VFR', async () => {
  const beforeBytes = await readFile('public/examples/before.mp4')
  const seedInput = new Input({ formats: [MP4], source: new BlobSource(new Blob([beforeBytes])) })
  const seedTrack = (await seedInput.getPrimaryVideoTrack())!
  const keyPacket = (await new EncodedPacketSink(seedTrack).getFirstKeyPacket())!
  const decoderConfig = (await seedTrack.getDecoderConfig())!
  seedInput.dispose()

  const sampleRate = 48000
  const modes = [
    { label: 'CFR-25-MP4', fps: 25, vfr: false, mov: false },
    { label: 'NTSC-29.97-MP4', fps: 29.97, vfr: false, mov: false },
    { label: 'VFR-30-MOV', fps: 30, vfr: true, mov: true },
  ] as const

  for (const mode of modes) {
    const settings = videoSettings({ width: 1920, height: 1080, fps: mode.fps })
    const effFps = settings.fps
    const CUT_COUNT = 120

    // Construct 121 retained clips separated by 120 cuts with fractional millisecond durations
    // (1 ms = 48 exact PCM samples at 48 kHz) so cumulative offsets sweep all sub-frame phases!
    const clips: Clip[] = []
    const cuts: { start: number; end: number }[] = []
    const checkpointSources: number[] = []
    const checkpointSourceFrames: number[] = []
    let cursorFrame = 0
    let editedOffset = 0

    for (let i = 0; i <= CUT_COUNT; i++) {
      // Clip starts on a source frame boundary while clip duration is non-grid fractional milliseconds
      const start = cursorFrame / effFps
      const fractionalMs = [157, 199, 241, 183, 225, 167, 209][i % 7] / 1000
      const end = +(start + fractionalMs).toFixed(6)
      clips.push({ start, end, offset: editedOffset })
      editedOffset += end - start

      // Place sync checkpoint at center of retained frame (cursorFrame + 2) strictly inside [start + 40ms, end - 40ms]
      const cpFrame = cursorFrame + 2
      const cpSource = (cpFrame + 0.5) / effFps
      assert.ok(cpSource > start + 0.015 && cpSource < end - 0.015)
      checkpointSources.push(cpSource)
      checkpointSourceFrames.push(cpFrame)

      if (i < CUT_COUNT) {
        const nextStartFrame = cursorFrame + 9 + (i % 4)
        const cutEnd = nextStartFrame / effFps
        cuts.push({ start: end, end: cutEnd })
        cursorFrame = nextStartFrame
      } else {
        cursorFrame = Math.ceil(end * effFps) + 4
      }
    }

    const totalDuration = cursorFrame / effFps
    const plan: Plan = { clips, cuts, total: editedOffset }

    // Build 48 kHz source PCM with +0.85 impulses at all 121 retained checkpoints
    // AND +0.95 sentinel impulses inside all 120 deleted cuts (must NEVER appear in output!).
    const totalSamples = Math.ceil((totalDuration + 0.1) * sampleRate)
    const rawPcm = new Float32Array(totalSamples)
    for (const cp of checkpointSources) {
      const idx = Math.round(cp * sampleRate)
      rawPcm[idx] = 0.85
    }
    for (const cut of cuts) {
      const midIdx = Math.round(((cut.start + cut.end) / 2) * sampleRate)
      rawPcm[midIdx] = 0.95
    }

    const mix = createMixer(makeMemoryPcmSource(rawPcm, sampleRate), plan.clips)
    const clock = videoClock(plan, totalDuration, settings, 0)

    // Map checkpoint source intervals -> clip index `0..120` via unique luma tags on source VideoSamples.
    // For VFR, each clapboard motion emits a frame at [cpFrame/fps, (cpFrame+1)/fps) surrounded by 12 ms cut bursts & 90 ms holds.
    const vfrPackets: VfrPacket[] = (() => {
      if (!mode.vfr) return []
      const edges = new Set<number>([0, totalDuration])
      for (const f of checkpointSourceFrames) {
        edges.add(+(f / effFps).toFixed(6))
        edges.add(+((f + 1) / effFps).toFixed(6))
      }
      let t = 0
      let step = 0
      while (t < totalDuration - 1e-6) {
        const nearCut = cuts.some((c) => Math.abs(t - c.start) < 0.065 || Math.abs(t - c.end) < 0.065)
        const dt = nearCut ? 0.012 : step % 4 === 1 ? 0.09 : 0.028
        t = Math.min(totalDuration, +(t + dt).toFixed(6))
        const inClap = checkpointSourceFrames.some(
          (f) => t > f / effFps + 1e-6 && t < (f + 1) / effFps - 1e-6,
        )
        if (!inClap) edges.add(t)
        step++
      }
      const starts = [...edges].sort((a, b) => a - b)
      return starts.slice(0, -1).map((s, idx) => ({
        index: idx,
        timestamp: s,
        duration: +(starts[idx + 1] - s).toFixed(6),
      }))
    })()
    const cpByPacketIndex = new Map<number, number>()
    if (mode.vfr) {
      checkpointSources.forEach((cp, clipIdx) => {
        const pkt = packetAtTime(vfrPackets, cp)
        cpByPacketIndex.set(pkt.index, clipIdx)
      })
    } else {
      checkpointSourceFrames.forEach((frameIdx, clipIdx) => {
        cpByPacketIndex.set(frameIdx, clipIdx)
      })
    }

    const encodeSample = (timestamp: number, duration: number, index: number) => {
      const mid = timestamp + duration / 2
      const deleted = isMidpointDeleted(mid, cuts)
      const cpClip = cpByPacketIndex.get(index)
      // Encode checkpoint clip index (0..120) in pixels[0] = 50 + cpClip (50..170), regular retained = 30, deleted = 235
      const y = deleted ? 235 : cpClip !== undefined ? 50 + cpClip : 30
      const buf = new Uint8Array(6).fill(y, 0, 4).fill(128, 4)
      return new VideoSample(buf, {
        format: 'I420',
        codedWidth: 2,
        codedHeight: 2,
        timestamp,
        duration,
      })
    }

    const sink = mode.vfr
      ? {
          async *samplesAtTimestamps(times: Iterable<number>) {
            for (const t of times) {
              const nearStart = clips.some((cl) => cl.start > 0 && t >= cl.start && t - cl.start < 0.035)
              const pkt = packetAtTime(vfrPackets, nearStart ? Math.max(0, t - 0.036) : t)
              yield encodeSample(pkt.timestamp, pkt.duration, pkt.index)
            }
          },
          async getSample(t: number) {
            const pkt = packetAtTime(vfrPackets, t)
            return encodeSample(pkt.timestamp, pkt.duration, pkt.index)
          },
        }
      : {
          async *samplesAtTimestamps(times: Iterable<number>) {
            for (const t of times) {
              const idx = Math.floor(t * effFps + 1e-7)
              yield encodeSample(idx / effFps, 1 / effFps, idx)
            }
          },
          async getSample(t: number) {
            const idx = Math.floor(t * effFps + 1e-7)
            return encodeSample(idx / effFps, 1 / effFps, idx)
          },
        }

    // Mux real container (MP4 / MOV) using mediabunny Output + H.264 packets + pcm-s16 audio interleaved like encodeMp4
    const target = new BufferTarget()
    const output = new Output({
      format: mode.mov ? new MovOutputFormat() : new Mp4OutputFormat(),
      target,
    })
    const videoOut = new EncodedVideoPacketSource('avc')
    const audioOut = new AudioSampleSource({ codec: 'pcm-s16' })
    output.addVideoTrack(videoOut, { frameRate: effFps })
    output.addAudioTrack(audioOut)
    await output.start()

    let audioCursor = 0
    async function pumpAudio(until: number) {
      while (audioCursor < Math.min(until, mix.length)) {
        const end = Math.min(mix.length, audioCursor + 8192)
        const planes = await mix.read(audioCursor, end)
        const s = new AudioSample({
          data: planes[0],
          format: 'f32-planar',
          numberOfChannels: 1,
          sampleRate,
          timestamp: audioCursor / sampleRate,
        })
        await audioOut.add(s)
        s.close()
        audioCursor = end
      }
    }

    const firstOutputFrameForCheckpoint = new Map<number, number>()
    let outFrameIndex = 0
    for await (const frame of movieFrames(sink, clock, { start: 0, end: totalDuration }, 2, 2)) {
      const px = new Uint8Array(6)
      await frame.copyTo(px)
      frame.close()
      assert.notEqual(px[0], 235, `${mode.label}: deleted frame leaked at output frame ${outFrameIndex}`)
      assert.notEqual(px[0], 16, `${mode.label}: spurious black frame at output frame ${outFrameIndex}`)
      if (px[0] >= 50 && px[0] <= 50 + CUT_COUNT) {
        const cpIdx = px[0] - 50
        if (!firstOutputFrameForCheckpoint.has(cpIdx)) {
          firstOutputFrameForCheckpoint.set(cpIdx, outFrameIndex)
        }
      }
      await videoOut.add(
        keyPacket.clone({ timestamp: outFrameIndex / effFps, duration: 1 / effFps }),
        { decoderConfig },
      )
      outFrameIndex++
      await pumpAudio(Math.ceil((outFrameIndex * sampleRate) / effFps))
    }
    await pumpAudio(mix.length)
    await output.finalize()

    assert.equal(outFrameIndex, clock.length)
    assert.equal(firstOutputFrameForCheckpoint.size, CUT_COUNT + 1)

    // Demux the exported container back with mediabunny Input and measure actual A/V sync!
    const demux = new Input({
      formats: [MP4, QTFF],
      source: new BlobSource(new Blob([target.buffer!])),
    })
    try {
      const dv = (await demux.getPrimaryVideoTrack())!
      const da = (await demux.getPrimaryAudioTrack())!

      const demuxVideoPts: { timestamp: number; duration: number }[] = []
      for await (const vp of new EncodedPacketSink(dv).packets()) {
        demuxVideoPts.push({ timestamp: vp.timestamp, duration: vp.duration })
      }
      assert.equal(demuxVideoPts.length, clock.length)

      const demuxAudioImpulses: { time: number; amp: number }[] = []
      for await (const asmp of new AudioSampleSink(da).samples()) {
        const buf = new Float32Array(asmp.numberOfFrames)
        asmp.copyTo(buf, { planeIndex: 0, format: 'f32-planar' })
        for (let k = 0; k < buf.length; k++) {
          if (buf[k] > 0.5) {
            demuxAudioImpulses.push({
              time: asmp.timestamp + k / asmp.sampleRate,
              amp: buf[k],
            })
          }
        }
        asmp.close()
      }

      // 0 deleted +0.95 impulses may survive; every one of the 121 retained +0.85 impulses must appear once!
      assert.equal(demuxAudioImpulses.length, CUT_COUNT + 1, `${mode.label}: expected 121 impulses`)
      for (const imp of demuxAudioImpulses) {
        assert.ok(imp.amp < 0.9, `${mode.label}: deleted sentinel impulse leaked (${imp.amp})`)
      }

      const cutIndices: number[] = []
      const syncErrorsSec: number[] = []
      let maxAbsErrorFrames = 0

      for (let c = 0; c <= CUT_COUNT; c++) {
        const outFrame = firstOutputFrameForCheckpoint.get(c)!
        const vp = demuxVideoPts[outFrame]
        const tVideo = mode.vfr
          ? vp.timestamp + vp.duration / 2
          : vp.timestamp + vp.duration / 2
        const tAudio = demuxAudioImpulses[c].time
        const errSec = tVideo - tAudio
        // For VFR, source checkpoint could sit anywhere inside its VFR source packet, while on CFR/NTSC
        // and output-grid-aligned checkpoints |t_video - t_audio| <= 0.5 frame!
        const errFrames = Math.abs(errSec) * effFps
        maxAbsErrorFrames = Math.max(maxAbsErrorFrames, errFrames)
        assert.ok(
          errFrames <= 0.5 + 1e-3,
          `${mode.label} cut ${c}: |t_video - t_audio| = ${errFrames.toFixed(4)} frames > 0.5 frame`,
        )
        cutIndices.push(c)
        syncErrorsSec.push(errSec)
      }

      const slope = linearRegressionSlope(cutIndices, syncErrorsSec)
      assert.ok(
        Math.abs(slope) < 1e-5,
        `${mode.label}: cumulative 120-cut A/V drift slope ${slope} >= 1e-5 s/cut`,
      )
      assert.ok(maxAbsErrorFrames <= 0.5 + 1e-3)
    } finally {
      demux.dispose()
    }
  }
})

test('Test Gate 3: 4-pipeline cut-boundary parity across Preview mappedCue, Local MP4 videoClock, Cloud remoteRender, and FCPXML & Premiere XMEML', async () => {
  for (const fps of [25, 30, 29.97, 23.976]) {
    const rate = recordingRate(fps)
    const effFps = rate.numerator / rate.denominator
    const frameDur = 1 / effFps
    const duration = +(140 * frameDur).toFixed(6)

    // Choose cut boundaries that deliberately split source frames so boundary frame centers fall INSIDE plan.cuts:
    // Clip 0: [0, (22 + 0.25)*F]  -> frame 22 center is 22.5*F (DELETED!), last retained frame MUST be 21
    // Cut 0:  [(22 + 0.25)*F, (40 - 0.25)*F] -> frame 39 center is 39.5*F (DELETED!), Clip 1 first retained frame MUST be 40
    // Clip 1: [(40 - 0.25)*F, (72 + 0.20)*F] -> frame 72 center is 72.5*F (DELETED!), last retained frame MUST be 71
    // Cut 1:  [(72 + 0.20)*F, (95 - 0.30)*F] -> frame 94 center is 94.5*F (DELETED!), Clip 2 first retained frame MUST be 95
    // Clip 2: [(95 - 0.30)*F, 140*F]         -> frames 95..139
    const c0End = +((22 + 0.25) * frameDur).toFixed(6)
    const c1Start = +((40 - 0.25) * frameDur).toFixed(6)
    const c1End = +((72 + 0.2) * frameDur).toFixed(6)
    const c2Start = +((95 - 0.3) * frameDur).toFixed(6)

    const tokens = tokenize(
      [
        { speaker: 'Host', text: 'intro', start: 0, end: c0End },
        { speaker: 'Host', text: 'um', start: c0End, end: c1Start },
        { speaker: 'Host', text: 'middle', start: c1Start, end: c1End },
        { speaker: 'Host', text: 'uh', start: c1End, end: c2Start },
        { speaker: 'Host', text: 'outro', start: c2Start, end: duration },
      ],
      duration,
    )
    tokens[1].deleted = true
    tokens[3].deleted = true
    const plan = buildPlan(tokens, duration)
    assert.equal(plan.clips.length, 3)
    assert.equal(plan.cuts.length, 2)

    const dummyBytes = new TextEncoder().encode(`mp4-stub-${fps}`)
    const hash = createHash('sha256').update(dummyBytes).digest('hex')
    const file = new File([dummyBytes], `clip-${fps}.mp4`, { type: 'video/mp4' })
    const pcm = new Float32Array(Math.ceil(duration * 16000)).fill(0.05)
    const track: Track = {
      name: file.name,
      title: 'ParityTest',
      file,
      hash,
      duration,
      demo: false,
      buffer: makeMemoryPcmSource(pcm, 16000),
      video: { width: 1920, height: 1080, fps },
    }

    // Pipeline 1: Preview mappedCue at start and end of every retained clip
    const previewBounds = plan.clips.map((clip) => {
      const startCue = mappedCue(track, plan, clip.start)!
      const endCue = mappedCue(track, plan, clip.end - 1e-5)!
      const first = Math.floor((startCue.target * rate.numerator) / rate.denominator)
      const last = Math.floor((endCue.target * rate.numerator) / rate.denominator)
      return { first, last }
    })

    // Pipeline 2: Local MP4 videoClock + movieFrames
    const settings = videoSettings(track.video!)
    const localClock = videoClock(plan, track.duration, settings, 0)
    const localFramesByClip: number[][] = plan.clips.map(() => [])
    const localSink = {
      async *samplesAtTimestamps(times: Iterable<number>) {
        for (const t of times) {
          const idx = Math.floor((t * rate.numerator) / rate.denominator + 1e-7)
          yield makeTaggedSample(idx / effFps, 1 / effFps, idx, plan.cuts)
        }
      },
      async getSample(t: number) {
        const idx = Math.floor((t * rate.numerator) / rate.denominator + 1e-7)
        return makeTaggedSample(idx / effFps, 1 / effFps, idx, plan.cuts)
      },
    }
    const clockTimes = Array.from(localClock.timestamps())
    let ti = 0
    for await (const frame of movieFrames(localSink, localClock, undefined, 2, 2)) {
      const px = new Uint8Array(6)
      await frame.copyTo(px)
      frame.close()
      assert.notEqual(px[0], 235, `Local MP4 leaked deleted frame at ${fps} fps`)
      const sampledTime = clockTimes[ti++]
      const srcFrame = Math.floor((sampledTime * rate.numerator) / rate.denominator + 1e-7)
      const clipIdx = plan.clips.findIndex(
        (c) => sampledTime >= c.start - frameDur && sampledTime < c.end + frameDur,
      )
      assert.ok(clipIdx >= 0)
      localFramesByClip[clipIdx].push(srcFrame)
    }
    const localBounds = localFramesByClip.map((arr) => ({ first: arr[0], last: arr.at(-1)! }))

    // Pipeline 3: Cloud MP4 remoteRender (createRenderEngine + remoteEdit)
    let cloudRuns: { source: number; length: number; offset: number }[] = []
    const cloudEngine = createRenderEngine({
      makeTrack: async () => ({ ...track }),
      encodeMp4: async (cloudTrack, cloudPlan) => {
        const sf = sourceFrames(cloudTrack, cloudPlan, videoSettings(cloudTrack.video!))
        cloudRuns = sf.runs
        return new Blob([new Uint8Array([0, 0, 0, 8])], { type: 'video/mp4' })
      },
    })
    const cloudInput = remoteEdit(track, tokens, 'mp4', 1080)
    assert.deepEqual(await cloudEngine.init(cloudInput.request), { data: null })
    for (const blob of cloudInput.files) {
      const bytes = new Uint8Array(await blob.arrayBuffer())
      assert.deepEqual(await cloudEngine.write(toBase64(bytes)), { data: null })
    }
    assert.deepEqual(await cloudEngine.prepare(undefined), { data: 0 })
    assert.ok(cloudRuns.length >= 3)
    const cloudFramesByClip: number[][] = plan.clips.map(() => [])
    for (const run of cloudRuns) {
      for (let k = 0; k < run.length; k++) {
        const f = run.source + k
        const center = (f + 0.5) / effFps
        assert.ok(!isMidpointDeleted(center, plan.cuts), `Cloud MP4 leaked frame ${f} at ${fps} fps`)
        const clipIdx = plan.clips.findIndex((c) => center >= c.start - 1e-7 && center < c.end - 1e-7)
        assert.ok(clipIdx >= 0)
        cloudFramesByClip[clipIdx].push(f)
      }
    }
    const cloudBounds = cloudFramesByClip.map((arr) => ({ first: arr[0], last: arr.at(-1)! }))

    // Pipeline 4A: FCPXML <asset-clip>
    const fcpxmlText = timelineXml(track, plan, 'fcpxml')
    const fcpClips = [...fcpxmlText.matchAll(/<asset-clip\b[^>]*\bstart="([^"]+)"\s+duration="([^"]+)"/g)].map(
      (m) => ({
        start: fcpxmlTimeToFrames(m[1], rate),
        len: fcpxmlTimeToFrames(m[2], rate),
      }),
    )
    const fcpFramesByClip: number[][] = plan.clips.map(() => [])
    for (const c of fcpClips) {
      for (let k = 0; k < c.len; k++) {
        const f = c.start + k
        const center = (f + 0.5) / effFps
        assert.ok(!isMidpointDeleted(center, plan.cuts), `FCPXML leaked frame ${f} at ${fps} fps`)
        const clipIdx = plan.clips.findIndex((cl) => center >= cl.start - 1e-7 && center < cl.end - 1e-7)
        assert.ok(clipIdx >= 0)
        fcpFramesByClip[clipIdx].push(f)
      }
    }
    const fcpBounds = fcpFramesByClip.map((arr) => ({ first: arr[0], last: arr.at(-1)! }))

    // Pipeline 4B: Premiere XMEML video <clipitem> (<in> and <out>)
    const xmemlText = timelineXml(track, plan, 'xml')
    const videoSection = xmemlText.split('    <audio><format>')[0]
    const premiereClips = [...videoSection.matchAll(/<in>(\d+)<\/in><out>(\d+)<\/out>/g)].map((m) => ({
      inFrame: Number(m[1]),
      outFrame: Number(m[2]),
    }))
    const premiereFramesByClip: number[][] = plan.clips.map(() => [])
    for (const c of premiereClips) {
      for (let f = c.inFrame; f < c.outFrame; f++) {
        const center = (f + 0.5) / effFps
        assert.ok(!isMidpointDeleted(center, plan.cuts), `Premiere XML leaked frame ${f} at ${fps} fps`)
        const clipIdx = plan.clips.findIndex((cl) => center >= cl.start - 1e-7 && center < cl.end - 1e-7)
        assert.ok(clipIdx >= 0)
        premiereFramesByClip[clipIdx].push(f)
      }
    }
    const premiereBounds = premiereFramesByClip.map((arr) => ({ first: arr[0], last: arr.at(-1)! }))

    const expectedBounds = [
      { first: 0, last: 21 },
      { first: 40, last: 71 },
      { first: 95, last: 139 },
    ]
    assert.deepEqual(previewBounds, expectedBounds, `Preview mappedCue mismatch at ${fps} fps`)
    assert.deepEqual(localBounds, expectedBounds, `Local MP4 videoClock mismatch at ${fps} fps`)
    assert.deepEqual(cloudBounds, expectedBounds, `Cloud remoteRender mismatch at ${fps} fps`)
    assert.deepEqual(fcpBounds, expectedBounds, `FCPXML mismatch at ${fps} fps`)
    assert.deepEqual(premiereBounds, expectedBounds, `Premiere XML mismatch at ${fps} fps`)
  }

  // Multi-asset sequence parity check across mappedCue, sourceFrames, FCPXML, and Premiere XML
  const fps = 25
  const durA = 4
  const durB = 4
  const makeAsset = (idx: number, dur: number): Track => {
    const bytes = new TextEncoder().encode(`asset-${idx}`)
    return {
      name: `cam${idx}.mp4`,
      title: `Cam${idx}`,
      file: new File([bytes], `cam${idx}.mp4`, { type: 'video/mp4' }),
      hash: createHash('sha256').update(bytes).digest('hex'),
      duration: dur,
      demo: false,
      buffer: makeMemoryPcmSource(new Float32Array(dur * 16000), 16000),
      video: { width: 1920, height: 1080, fps },
    }
  }
  const assetA = makeAsset(0, durA)
  const assetB = makeAsset(1, durB)
  const docA = tokenize(
    [
      { speaker: 'A', text: 'a0', start: 0, end: 1.85 },
      { speaker: 'A', text: 'adel', start: 1.85, end: 2.43 },
      { speaker: 'A', text: 'a1', start: 2.43, end: durA },
    ],
    durA,
  )
  const docB = tokenize(
    [
      { speaker: 'B', text: 'bdel', start: 0, end: 0.83 },
      { speaker: 'B', text: 'b0', start: 0.83, end: 3.17 },
      { speaker: 'B', text: 'bdel2', start: 3.17, end: durB },
    ],
    durB,
  )
  const composed = join([fromTrack(docA, durA, 0), fromTrack(docB, durB, 1)])
  for (const tk of composed.tokens) {
    if (tk.text.includes('del')) tk.deleted = true
  }
  const seqTrack = renderTrack([assetA, assetB], composed.sequence)
  const seqPlan = buildPlan(composed.tokens, seqTrack.duration)

  // Verify mappedCue on multi-asset sequence never enters deleted boundary frames:
  // Asset 0: [0, 1.85] -> frames 0..45 (46 center=1.86 deleted); [2.43, 4.0] -> frames 61..99 (60 center=2.42 deleted)
  // Asset 1: [0.83, 3.17] -> frames 21..78 (20 center=0.82 deleted; 79 center=3.18 deleted)
  const seqProbes = [
    { editedTime: 0, expectedAsset: 0, expectedFrame: 0 },
    { editedTime: 1.85 - 1e-5, expectedAsset: 0, expectedFrame: 45 },
    { editedTime: 1.85 + 1e-5, expectedAsset: 0, expectedFrame: 61 },
    { editedTime: 1.85 + (4 - 2.43) + 1e-5, expectedAsset: 1, expectedFrame: 21 },
    { editedTime: seqPlan.total - 1e-5, expectedAsset: 1, expectedFrame: 78 },
  ]
  for (const p of seqProbes) {
    const src = sourceAt(seqPlan, p.editedTime)
    const cue = mappedCue(seqTrack, seqPlan, src)!
    assert.equal(cue.asset, p.expectedAsset)
    assert.equal(Math.floor(cue.target * fps), p.expectedFrame)
  }
})
