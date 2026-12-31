import type { BrowserName } from './names.ts'
import { baselineFindings } from './runs.ts'
import type { BaselineEntry, Provenance, ReviewFile, RunRecord, Tile } from './types.ts'

/** Version of one engine. Runs without `engines` were Chromium only, recorded as `browser`. */
const engineVersion = (p: Provenance, name: BrowserName): string | undefined =>
  p.engines ? p.engines[name] : name === 'chromium' ? p.browser : undefined

/** Whether a tile from this engine can be compared: other engines in either run do not matter. */
export function compatibleProvenance(
  a?: Provenance,
  b?: Provenance,
  browser: BrowserName = 'chromium',
): boolean {
  return (
    !!a &&
    !!b &&
    !!engineVersion(a, browser) &&
    engineVersion(a, browser) === engineVersion(b, browser) &&
    a.platform === b.platform &&
    JSON.stringify(Object.entries(a.policy).sort()) ===
      JSON.stringify(Object.entries(b.policy).sort())
  )
}

export function findingsMatch(tile: Tile, accepted: string[] = []): boolean {
  const current = baselineFindings(tile).sort()
  const previous = [...accepted].sort()
  return current.length === previous.length && current.every((value, i) => value === previous[i])
}

/** Strict sign-off is separate from the backwards-compatible pixel-only diff. */
export function evaluateGate(
  run: RunRecord,
  review: ReviewFile,
  rows: { id: string; result: string }[],
  baselines: Record<string, BaselineEntry | undefined> = {},
): string[] {
  const reasons: string[] = []
  if (!run.coverage?.length) reasons.push('Coverage unknown; recapture with this version.')
  if (!run.provenance) reasons.push('Capture provenance unknown; recapture with this version.')
  if (!run.tiles.length) reasons.push('No captured evidence.')
  const tiles = new Map(run.tiles.map((tile) => [tile.id, tile]))
  const comparisons = new Map(rows.map((row) => [row.id, row.result]))
  const captured = new Set<string>()
  for (const entry of run.coverage ?? []) {
    if (entry.outcome === 'captured') captured.add(entry.id)
    if (
      entry.outcome === 'excluded' &&
      entry.exclusionSource === 'manifest' &&
      entry.reason?.trim()
    )
      continue
    if (entry.outcome !== 'captured' || !tiles.has(entry.id)) {
      reasons.push(`${entry.id}: incomplete coverage (${entry.outcome})`)
    }
  }
  for (const tile of run.tiles) {
    if (!captured.has(tile.id)) {
      reasons.push(`${tile.id}: capture not represented in completed coverage`)
    }
    if (tile.error) reasons.push(`${tile.id}: capture failed`)
    if (
      run.provenance?.policy.accessibility &&
      (!tile.accessibility || tile.accessibility.error || tile.accessibility.violations.length)
    )
      reasons.push(`${tile.id}: accessibility findings or incomplete scan`)
    if (tile.stability === 'unstable') reasons.push(`${tile.id}: unstable capture`)
    const decision = review.tiles[tile.id]?.decision
    // A person already approved these exact bytes when the baseline was promoted. Asking again on
    // every run is what makes strict review unusable past a few dozen screens. Rejections still win.
    // Identical pixels do not mean an identical page: a new console error or a 500 needs a person,
    // so only the findings that were accepted with the baseline carry over.
    const carried =
      !decision &&
      !!tile.imageHash &&
      tile.imageHash === baselines[tile.id]?.imageHash &&
      findingsMatch(tile, baselines[tile.id]?.findings)
    if (decision !== 'approve' && !carried)
      reasons.push(`${tile.id}: ${decision === 'reject' ? 'rejected' : 'pending review'}`)
    const result = comparisons.get(tile.id)
    if (result !== 'ok') reasons.push(`${tile.id}: ${result ?? 'comparison missing'}`)
    if (!tile.recipeHash || tile.recipeHash !== baselines[tile.id]?.recipeHash)
      reasons.push(`${tile.id}: capture recipe unknown or differs from baseline`)
    if (!compatibleProvenance(run.provenance, baselines[tile.id]?.provenance, tile.browser)) {
      reasons.push(`${tile.id}: baseline provenance unknown or incompatible`)
    }
  }
  return reasons
}

/** One line per tile: `id: first; second`. Reasons not shaped `id: text` stay as they are. */
export function groupReasons(reasons: string[]): string[] {
  const byTile = new Map<string, string[]>()
  for (const reason of reasons) {
    const at = reason.indexOf(': ')
    const key = at > 0 ? reason.slice(0, at) : reason
    const text = at > 0 ? reason.slice(at + 2) : ''
    const list = byTile.get(key) ?? []
    if (text) list.push(text)
    byTile.set(key, list)
  }
  return [...byTile].map(([key, list]) => (list.length ? `${key}: ${list.join('; ')}` : key))
}
