// Synthetic transcripts only. No uploads, keys or calls to a hosted model.
import { evalCases, measure } from '../src/eval'
import { localRetakes } from '../src/rough'

const rows = (['en', 'zh'] as const).map((lang) => {
  const c = evalCases[lang]
  const proposals = localRetakes(c.tokens)
  return {
    ...measure('local', lang, proposals),
    reviewOnly: proposals.filter((p) => p.reviewFirst).length,
    missedLabels: c.cut
      .filter((s) => !proposals.some((p) => p.start === s.start && p.end === s.end))
      .map((s) => s.label),
    proposalsByIndex: proposals.map(({ start, end }) => [start, end]),
  }
})
console.log(JSON.stringify(rows, null, 2))
if (rows.some((r) => r.falsePositives > 0 || r.missed > 0)) process.exitCode = 1
