import { isDownmixed, type AudioSource } from './source'
import { needsGapReview, type Arrangement } from './edl'
import type { cutDetails } from './cutRanges'

type Cut = ReturnType<typeof cutDetails>[number]

export interface AcousticProfile {
  ms: number
  peaks: Float32Array
  rms: Float32Array
  zcr: Float32Array
}

export type EdgeStrategy = '1A-peak-5ms' | '1B-rms-2ms' | '1C-rms-zcr-zc'
export type CoArticulationPolicy = 'preserve-phoneme' | 'tight-cut' | 'flag-review'

export interface CoArticulationDecision {
  policy: CoArticulationPolicy
  coArticulated: boolean
  boundaryRms: number
  boundaryZcr: number
  shiftMs: number
  noBorrow: boolean
  needsReview: boolean
}

const FRICATIVE_ZCR = 0.2
const FRICATIVE_RMS = 0.0022
const ACTIVE_RMS = 0.0065
const ACTIVE_PEAK = 0.013
const SILENCE_PEAK = 0.0032
const SILENCE_RMS = 0.002
const ZCR_DITHER_STEP = 2e-4

// Reordering and importing a new sidecar can leave a physical splice
// inside a label, even if the label has no breakBefore marker.
export function oneSpan(doc: Arrangement, start: number, end: number) {
  let at = 0
  for (const span of doc.sequence) {
    const stop = at + span.end - span.start
    if (start >= at - 1e-7 && end <= stop + 1e-7) return true
    at = stop
  }
  return false
}

function openVerifiedReader(source: AudioSource): { reader: AudioSource; dispose: () => void } | undefined {
  let opened: AudioSource | undefined
  if (isDownmixed(source)) {
    if (!source.original) return
    try {
      opened = source.original.open()
    } catch {
      return
    }
    if (!opened || isDownmixed(opened) || opened.numberOfChannels < source.original.numberOfChannels) {
      if (opened && opened !== source) opened.dispose?.()
      return
    }
  }
  const reader = opened ?? source
  return {
    reader,
    dispose() {
      if (opened && opened !== source) opened.dispose?.()
    },
  }
}

async function timedChunkRead(
  reader: AudioSource,
  lo: number,
  hi: number,
  signal?: AbortSignal,
): Promise<Float32Array[] | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancel: () => void
  const timeout = new Promise<undefined>((resolve) => {
    cancel = () => resolve(undefined)
    timer = setTimeout(cancel, 3000)
    signal?.addEventListener('abort', cancel, { once: true })
  })
  try {
    const data = await Promise.race([reader.read(lo, hi, signal), timeout])
    if (!data || data.length !== reader.numberOfChannels || data.some((c) => c.length !== hi - lo)) return
    return data
  } catch {
    return
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', cancel!)
    signal?.throwIfAborted()
  }
}

async function readProfileFromReader(
  reader: AudioSource,
  durationLimit: number,
  start: number,
  end: number,
  ms: number,
  signal?: AbortSignal,
): Promise<AcousticProfile | undefined> {
  signal?.throwIfAborted()
  if (!(start >= 0 && end > start && end - start <= 180 && end <= durationLimit + 1e-7 && ms >= 1)) return
  const { sampleRate: rate, numberOfChannels: channels } = reader
  const first = Math.round(start * rate),
    wantedStop = Math.round(end * rate)
  if (reader.length < wantedStop) return
  const stop = wantedStop
  const count = Math.ceil(((end - start) * 1000) / ms - 1e-7)
  if (stop - first < count || !count) return

  const peaks = new Float32Array(count)
  const rms = new Float32Array(count)
  const zcr = new Float32Array(count)
  const sumSq = new Float64Array(channels * count)
  const binCount = new Uint32Array(count)
  const crossings = new Uint32Array(channels * count)
  const transitions = new Uint32Array(channels * count)
  const prevSample = new Float32Array(channels)
  const prevFrame = new Int32Array(channels).fill(-1)

  const chunk = Math.max(1, Math.min(2 * rate, Math.floor(1048576 / channels)))
  for (let lo = first; lo < stop; lo += chunk) {
    signal?.throwIfAborted()
    const hi = Math.min(stop, lo + chunk)
    const data = await timedChunkRead(reader, lo, hi, signal)
    if (!data) return
    for (let ch = 0; ch < channels; ch++) {
      const c = data[ch]
      const base = ch * count
      let lastVal = prevSample[ch]
      let lastBin = prevFrame[ch]
      for (let i = 0; i < c.length; i++) {
        const v = c[i]
        if (!Number.isFinite(v)) return
        const frame = Math.min(count - 1, Math.floor(((lo + i - first) * 1000) / (rate * ms)))
        const abs = Math.abs(v)
        if (abs > peaks[frame]) peaks[frame] = abs
        sumSq[base + frame] += v * v
        if (ch === 0) binCount[frame]++
        if (lastBin === frame) {
          transitions[base + frame]++
          if (
            ((lastVal > 0 && v <= 0) || (lastVal < 0 && v >= 0)) &&
            Math.abs(v - lastVal) >= ZCR_DITHER_STEP
          ) {
            crossings[base + frame]++
          }
        }
        lastVal = v
        lastBin = frame
      }
      prevSample[ch] = lastVal
      prevFrame[ch] = lastBin
    }
  }

  for (let f = 0; f < count; f++) {
    const n = binCount[f]
    if (!n) continue
    let maxRms = 0
    let maxZcr = 0
    for (let ch = 0; ch < channels; ch++) {
      const idx = ch * count + f
      const r = Math.sqrt(sumSq[idx] / n)
      if (r > maxRms) maxRms = r
      const trCount = transitions[idx]
      if (trCount > 0) {
        const z = crossings[idx] / trCount
        if (z > maxZcr) maxZcr = z
      }
    }
    rms[f] = maxRms
    zcr[f] = maxZcr
  }
  return { ms, peaks, rms, zcr }
}

// Multi-channel acoustic profile (peak, RMS, high-frequency ZCR) for a short selection.
export async function readAcousticProfile(
  source: AudioSource,
  start: number,
  end: number,
  ms: number,
  signal?: AbortSignal,
): Promise<AcousticProfile | undefined> {
  signal?.throwIfAborted()
  if (!(start >= 0 && end > start && end - start <= 180 && end <= source.duration + 1e-7 && ms >= 1)) return
  const handle = openVerifiedReader(source)
  if (!handle) return
  try {
    return await readProfileFromReader(handle.reader, source.duration, start, end, ms, signal)
  } finally {
    handle.dispose()
  }
}

// Peak envelope for a short selection. A missing, invalid or downmixed
// channel is never evidence of silence. Bound both scratch space and wait.
export async function readEnvelope(
  source: AudioSource,
  start: number,
  end: number,
  ms: number,
  signal?: AbortSignal,
) {
  const profile = await readAcousticProfile(source, start, end, ms, signal)
  return profile?.peaks
}

function reverseProfile(p: AcousticProfile): AcousticProfile {
  return {
    ms: p.ms,
    peaks: p.peaks.slice().reverse(),
    rms: p.rms.slice().reverse(),
    zcr: p.zcr.slice().reverse(),
  }
}

// Baseline 5 ms peak-only valley detector (Option 1A).
function handlePeak5ms(peaks: Float32Array) {
  if (peaks.subarray(0, 7).some((p) => p < 0.018)) return 0
  let quiet = -1
  for (let i = 7; i < peaks.length; i++) {
    if (peaks[i] <= 0.003) {
      if (quiet < 0) quiet = i
      if (i - quiet >= 9) return (quiet - 5) * 5 + 25
    } else if (quiet >= 0) return 0
  }
  return 0
}

// Fine 2 ms RMS-only valley detector without ZCR consonant protection (Option 1B).
function handleRmsOnly2ms(profile: AcousticProfile) {
  const { rms } = profile
  if (rms.length < 36) return 0
  let activeLead = 0
  for (let i = 0; i < 13; i++) if (rms[i] >= 0.005) activeLead++
  if (activeLead < 5) return 0
  let quiet = -1
  for (let i = 10; i < rms.length; i++) {
    if (rms[i] <= 0.0065) {
      if (quiet < 0) quiet = i
      if (i - quiet >= 23) return quiet * 2
    } else if (quiet >= 0) return 0
  }
  return 0
}

function isFricativeBin(p: AcousticProfile, i: number) {
  return p.zcr[i] >= FRICATIVE_ZCR && p.rms[i] >= FRICATIVE_RMS
}
function isActiveSpeechBin(p: AcousticProfile, i: number) {
  return p.rms[i] >= ACTIVE_RMS || p.peaks[i] >= ACTIVE_PEAK || isFricativeBin(p, i)
}
function isTrueSilenceBin(p: AcousticProfile, i: number) {
  return (
    p.peaks[i] <= SILENCE_PEAK &&
    p.rms[i] <= SILENCE_RMS &&
    !(p.zcr[i] >= FRICATIVE_ZCR && p.rms[i] >= 0.0012)
  )
}

// 2 ms RMS + High-Frequency ZCR valley detector (Option 1C).
// Treats unvoiced fricative bursts (high ZCR) as active speech, retains low-ZCR
// breaths, and requires >= 48 ms of true silence without jumping across syllable dips.
function handleProfile2ms(profile: AcousticProfile) {
  const { ms } = profile
  const n = profile.peaks.length
  const preBins = Math.max(4, Math.floor(20 / ms)) // [edge - 25ms, edge - 5ms]
  const needQuietBins = Math.max(9, Math.round(48 / ms))
  if (n < preBins + needQuietBins + 2) return 0

  let activeCount = 0
  let silentStreak = 0
  for (let i = 0; i < preBins; i++) {
    if (isActiveSpeechBin(profile, i)) activeCount++
    if (isTrueSilenceBin(profile, i)) {
      silentStreak++
      if (silentStreak >= 2) return 0
    } else {
      silentStreak = 0
    }
  }
  if (activeCount < Math.ceil(preBins * 0.5)) return 0

  let quiet = -1
  let dipLen = 0
  for (let i = preBins; i < n; i++) {
    if (isTrueSilenceBin(profile, i)) {
      if (quiet < 0) quiet = i
      dipLen++
      if (dipLen >= needQuietBins) {
        // Window starts 25 ms outside nominal edge; leaving 25 ms (breath + 15 ms handle)
        // inside the confirmed silence valley places the cut at quiet * ms from nominal edge.
        return quiet * ms
      }
    } else if (quiet >= 0) {
      // Allow a single 2 ms zero-crossing bin dip inside voiced speech; abort on >= 4 ms syllable closure dips.
      if (dipLen >= 2) return 0
      quiet = -1
      dipLen = 0
    }
  }
  return 0
}

async function snapOffsetToZeroCrossing(
  reader: AudioSource,
  nominalSec: number,
  signedOffsetMs: number,
  signal?: AbortSignal,
): Promise<number> {
  if (!signedOffsetMs) return 0
  const rate = reader.sampleRate
  const targetSec = nominalSec + signedOffsetMs / 1000
  const center = Math.round(targetSec * rate)
  const radius = Math.max(1, Math.round(0.0015 * rate))
  const lo = Math.max(0, center - radius)
  const hi = Math.min(reader.length, center + radius + 1)
  if (hi - lo < 2) return Math.round(signedOffsetMs)
  const data = await timedChunkRead(reader, lo, hi, signal)
  if (!data) return Math.round(signedOffsetMs)

  let bestIdx = Math.min(hi - 1, Math.max(lo, center))
  let bestScore = Infinity
  for (let idx = lo; idx < hi; idx++) {
    const k = idx - lo
    let maxAbs = 0
    let crossed = false
    for (let ch = 0; ch < data.length; ch++) {
      const v = data[ch][k]
      if (!Number.isFinite(v)) return Math.round(signedOffsetMs)
      const a = Math.abs(v)
      if (a > maxAbs) maxAbs = a
      if (k > 0) {
        const prev = data[ch][k - 1]
        if ((prev >= 0 && v <= 0) || (prev <= 0 && v >= 0)) crossed = true
      }
    }
    // Prefer true zero-crossings / silence near center without drifting > 1 ms
    const distPenalty = (Math.abs(idx - center) / radius) * 1e-4
    const score = (crossed ? maxAbs * 0.5 : maxAbs) + distPenalty
    if (score < bestScore) {
      bestScore = score
      bestIdx = idx
    }
  }
  const snappedMs = Math.round((bestIdx / rate - nominalSec) * 1000)
  return signedOffsetMs > 0 ? Math.max(1, snappedMs) : Math.min(-1, snappedMs)
}

export function classifyCoArticulatedCut(
  profile: AcousticProfile,
  policy: CoArticulationPolicy = 'preserve-phoneme',
  boundaryOffsetMs = 25,
): CoArticulationDecision {
  const valleyShiftMs =
    profile.ms === 5 ? handlePeak5ms(profile.peaks) : handleProfile2ms(profile)
  const centerBin = Math.min(
    profile.rms.length - 1,
    Math.max(0, Math.round(boundaryOffsetMs / profile.ms)),
  )
  const from = Math.max(0, centerBin - 2)
  const to = Math.min(profile.rms.length - 1, centerBin + 2)
  let boundaryRms = 0
  let boundaryZcr = 0
  for (let i = from; i <= to; i++) {
    if (profile.rms[i] > boundaryRms) boundaryRms = profile.rms[i]
    if (profile.zcr[i] > boundaryZcr) boundaryZcr = profile.zcr[i]
  }

  if (valleyShiftMs > 0) {
    return {
      policy,
      coArticulated: false,
      boundaryRms,
      boundaryZcr,
      shiftMs: valleyShiftMs,
      noBorrow: false,
      needsReview: false,
    }
  }

  const coArticulated =
    boundaryRms >= 0.0045 || (boundaryZcr >= FRICATIVE_ZCR && boundaryRms >= FRICATIVE_RMS)
  if (!coArticulated) {
    return {
      policy,
      coArticulated: false,
      boundaryRms,
      boundaryZcr,
      shiftMs: 0,
      noBorrow: false,
      needsReview: false,
    }
  }

  if (policy === 'tight-cut') {
    const maxBins = Math.min(profile.rms.length - 1, centerBin + Math.max(1, Math.round(12 / profile.ms)))
    let bestBin = Math.min(profile.rms.length - 1, centerBin + 1)
    let minEnergy = Infinity
    for (let i = centerBin + 1; i <= maxBins; i++) {
      if (profile.rms[i] < minEnergy) {
        minEnergy = profile.rms[i]
        bestBin = i
      }
    }
    const shiftMs = Math.max(profile.ms, Math.min(12, (bestBin - centerBin) * profile.ms))
    return {
      policy,
      coArticulated: true,
      boundaryRms,
      boundaryZcr,
      shiftMs,
      noBorrow: true,
      needsReview: false,
    }
  }

  if (policy === 'flag-review') {
    return {
      policy,
      coArticulated: true,
      boundaryRms,
      boundaryZcr,
      shiftMs: 0,
      noBorrow: true,
      needsReview: boundaryRms >= 0.008 || boundaryZcr >= FRICATIVE_ZCR,
    }
  }

  return {
    policy,
    coArticulated: true,
    boundaryRms,
    boundaryZcr,
    shiftMs: 0,
    noBorrow: true,
    needsReview: false,
  }
}

export async function suggestEdgesWithStrategy(
  doc: Arrangement,
  source: AudioSource,
  cut: Cut,
  strategy: EdgeStrategy,
  signal?: AbortSignal,
) {
  const { left, right, first, last, nominalStart: a, nominalEnd: b } = cut
  const unchanged = { left, right }
  const tokens = doc.tokens,
    before = tokens[first - 1],
    after = tokens[last + 1]
  if (
    left ||
    right ||
    cut.span < 140 ||
    !before ||
    !after ||
    (isDownmixed(source) && !source.original) ||
    !oneSpan(doc, a - 0.025, b + 0.025)
  )
    return unchanged
  for (let i = first - 1; i <= last + 1; i++) {
    const t = tokens[i]
    if (
      t.protected ||
      t.reviewBefore ||
      t.mediaOnly ||
      t.waveCut ||
      needsGapReview(t) ||
      t.speaker !== before.speaker ||
      (i >= first && (t.breakBefore || t.leadIn)) ||
      (i >= first && i <= last && (!t.deleted || t.trim))
    )
      return unchanged
  }
  const reach = Math.min(36, Math.floor(cut.span / 10)) * 0.005
  const binMs = strategy === '1A-peak-5ms' ? 5 : 2
  const opened = openVerifiedReader(source)
  if (!opened) return unchanged
  try {
    const l = await readProfileFromReader(opened.reader, source.duration, a - 0.025, a + reach, binMs, signal)
    if (!l) return unchanged
    const r = await readProfileFromReader(opened.reader, source.duration, b - reach, b + 0.025, binMs, signal)
    if (!r) return unchanged

    let start =
      strategy === '1A-peak-5ms'
        ? handlePeak5ms(l.peaks)
        : strategy === '1B-rms-2ms'
          ? handleRmsOnly2ms(l)
          : handleProfile2ms(l)
    let end =
      strategy === '1A-peak-5ms'
        ? handlePeak5ms(r.peaks.slice().reverse())
        : strategy === '1B-rms-2ms'
          ? handleRmsOnly2ms(reverseProfile(r))
          : handleProfile2ms(reverseProfile(r))

    if (strategy === '1C-rms-zcr-zc') {
      if (start > 0) start = await snapOffsetToZeroCrossing(opened.reader, a, start, signal)
      if (end > 0) end = -(await snapOffsetToZeroCrossing(opened.reader, b, -end, signal))
    }

    // The nominal cut can include unlabelled time after a short word.
    // No proposed edge may give back more than a quarter of the actual
    // first/last token or one third of a single label in total.
    const firstLength = tokens[first].end - tokens[first].start
    const lastLength = tokens[last].end - tokens[last].start
    if (
      start + end > cut.span ||
      start > firstLength * 250 ||
      end > lastLength * 250 ||
      (first === last && start + end > (firstLength * 1000) / 3)
    )
      return unchanged
    return { left: start, right: -end || 0 }
  } finally {
    opened.dispose()
  }
}

export async function suggestEdges(doc: Arrangement, source: AudioSource, cut: Cut, signal?: AbortSignal) {
  return suggestEdgesWithStrategy(doc, source, cut, '1C-rms-zcr-zc', signal)
}
