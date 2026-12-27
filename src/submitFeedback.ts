import type { Feedback } from './feedback'
import { feedbackNote } from './feedback'
import { edgeBuild } from './modelParts'

// The static backup never posts across origins. A visitor can open the
// dedicated feedback form explicitly, without a referrer or a query string.
export const feedbackSite = 'https://wordcut-studio-an7.pages.dev/feedback'
declare const __WORDCUT_CLOUD__: boolean
const privateWorkspace = typeof __WORDCUT_CLOUD__ !== 'undefined' && __WORDCUT_CLOUD__
export const canSubmit = edgeBuild && !privateWorkspace
export const usesFeedbackSite = () => privateWorkspace || location.hostname === 'zzgtylor.github.io'
export async function sendFeedback({ device, task, result, length }: Feedback) {
  const values = { device, task, result, length }
  if (!canSubmit || !feedbackNote(values, 'en')) return false
  try {
    const response = await fetch('/api/feedback', {
      method: 'POST',
      credentials: 'omit',
      mode: 'same-origin',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
      signal: AbortSignal.timeout(12000),
    })
    return response.status === 204
  } catch {
    return false
  }
}
