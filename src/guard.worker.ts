import { computeGuards } from './rough'

type GuardRequest = {
  tokens: Parameters<typeof computeGuards>[0]
  reuse: Parameters<typeof computeGuards>[1]
}

self.onmessage = ({ data }: MessageEvent<GuardRequest>) => {
  const guards = computeGuards(data.tokens, data.reuse)
  self.postMessage(guards, { transfer: [guards.quoted.buffer, guards.reserved.buffer] })
}
