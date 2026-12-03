import type { Decision, ReviewEntry, ReviewFile, Tile } from './types.ts'

export interface ReviewPatch {
  tileId: string
  decision?: Decision | null
  note?: string
  anchor?: ReviewEntry['anchor'] | null
}

/** Pure merge: only the fields present in the patch change. */
export function mergeReview(
  existing: ReviewFile | null | undefined,
  patch: ReviewPatch,
  now = new Date().toISOString(),
): ReviewFile {
  const tiles = { ...(existing?.tiles ?? {}) }
  const prev: ReviewEntry = tiles[patch.tileId] ?? { decision: null, note: '', updatedAt: now }
  const anchor = patch.anchor === undefined ? prev.anchor : patch.anchor
  tiles[patch.tileId] = {
    decision: patch.decision === undefined ? prev.decision : patch.decision,
    note: patch.note === undefined ? prev.note : patch.note,
    updatedAt: now,
    ...(anchor ? { anchor } : {}),
  }
  return { tiles }
}

/**
 * Decisions and notes from the previous run, kept for every tile whose screenshot is byte-identical
 * (same id, same image hash, no capture error). A changed or failed screenshot starts undecided, so
 * a recapture never carries an approval onto pixels nobody looked at.
 */
export function carryReview(
  previousTiles: readonly Tile[],
  previousReview: ReviewFile,
  tiles: readonly Tile[],
): ReviewFile {
  const before = new Map(previousTiles.map((t) => [t.id, t]))
  const carried: Record<string, ReviewEntry> = {}
  for (const tile of tiles) {
    const entry = previousReview.tiles[tile.id]
    const old = before.get(tile.id)
    if (!entry || !old || tile.error || old.error || !tile.imageHash) continue
    if (old.imageHash !== tile.imageHash) continue
    carried[tile.id] = entry
  }
  return { tiles: carried }
}
