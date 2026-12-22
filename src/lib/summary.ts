import type { Box } from './types.ts'

export const SUMMARY_MARKER = '<!-- design-spine -->'
export const SUMMARY_ROW_CAP = 50

export interface SummaryInput {
  rows: { id: string; result: string; ratio: string; box?: Box }[]
  threshold: number
  /** Limit on changed pixels in one area; absent when it is off. */
  maxRegionPixels?: number
  policy: string
  gateReasons: string[]
  /** Number of failures the CLI counted; it decides pass or fail. */
  failed: number
  /** Approved baselines with no screen in this run. */
  orphans?: string[]
  /** Where reviewers find the full report. */
  reportArtifact?: string
}

const RESULTS = [
  'ok',
  'CHANGED',
  'subtle',
  'structure-changed',
  'new',
  'size-changed',
  'no-capture',
  'modified-capture',
  'modified-baseline',
  'unreadable',
]

/** Ids and reasons come from user manifests, so neutralise Markdown and HTML. */
export function escapeMarkdown(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/[&\\|<>`]/g, (c) =>
      c === '&' ? '&amp;' : c === '<' ? '&lt;' : c === '>' ? '&gt;' : `\\${c}`,
    )
}

export function buildSummary(input: SummaryInput): string {
  const { rows, failed } = input
  const counts = new Map<string, number>()
  for (const r of rows) counts.set(r.result, (counts.get(r.result) ?? 0) + 1)
  const kinds = [...RESULTS, ...[...counts.keys()].filter((k) => !RESULTS.includes(k))]
  const parts = kinds
    .filter((k) => (counts.get(k) ?? 0) > 0 || k === 'ok')
    .map((k) => `${counts.get(k) ?? 0} ${escapeMarkdown(k)}`)
  // A passing run with new or subtle screens still needs a person, so it is not "passed".
  const review = rows.some((r) => r.result === 'new' || r.result === 'subtle')
  const lines = [
    SUMMARY_MARKER,
    `## Design Spine: ${failed ? 'failed' : review ? 'review needed' : 'passed'}`,
    '',
    `${rows.length} tiles (${parts.join(', ')}). Policy: ${escapeMarkdown(input.policy)}, threshold ${input.threshold}${input.maxRegionPixels ? `, or more than ${input.maxRegionPixels} changed pixels in one area` : ''}.`,
    '',
  ]
  if (rows.length && rows.every((r) => r.result === 'new'))
    lines.push(
      'No approved baselines were found. If you approved and committed baselines, check that `.gitignore` does not exclude `.design-spine/baselines/` (a repo-wide `*.png` rule does).',
      '',
    )
  const shown = rows.filter((r) => r.result !== 'ok')
  if (shown.length) {
    lines.push('| Tile | Result | Ratio | Changed area |', '| --- | --- | --- | --- |')
    for (const r of shown.slice(0, SUMMARY_ROW_CAP))
      lines.push(
        `| ${escapeMarkdown(r.id)} | ${escapeMarkdown(r.result)} | ${escapeMarkdown(r.ratio)} | ${r.box ? `${r.box.w}x${r.box.h} px at ${r.box.x}, ${r.box.y}` : '-'} |`,
      )
    if (shown.length > SUMMARY_ROW_CAP) lines.push('', `and ${shown.length - SUMMARY_ROW_CAP} more`)
    lines.push('')
  }
  if (input.orphans?.length) {
    const more = input.orphans.length - 5
    lines.push(
      `${input.orphans.length} approved baselines have no screen in this run, so nothing checks them: ${input.orphans.slice(0, 5).map(escapeMarkdown).join(', ')}${more > 0 ? ` and ${more} more` : ''}.`,
      '',
    )
  }
  if (input.gateReasons.length) {
    lines.push('Strict gate reasons:', '')
    for (const reason of input.gateReasons) lines.push(`- ${escapeMarkdown(reason)}`)
    lines.push('')
  }
  lines.push(
    `Full report with screenshots: download the \`${input.reportArtifact ?? 'design-spine-report'}\` artifact from this run.`,
    '',
  )
  return lines.join('\n')
}
