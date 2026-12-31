import { cpSync, existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { ariaFileFor } from './aria.ts'
import { carryReview } from './review.ts'
import { createRunDirectory, type loadReview, loadRun, setLatest, writeJson } from './runs.ts'
import type { CoverageEntry, Provenance, RunRecord, ShardInfo, Tile } from './types.ts'

/** Parse `i/n` (1-based). */
export function parseShard(value: string): ShardInfo {
  const m = /^(\d+)\/(\d+)$/.exec(value.trim())
  const index = Number(m?.[1])
  const total = Number(m?.[2])
  if (!m || total < 1 || index < 1 || index > total || total > 1000)
    throw new Error(
      `--shard must look like <index>/<total> with 1 <= index <= total, for example 1/3. Got "${value}".`,
    )
  return { index, total }
}

/**
 * Shard of each job, 1-based. A route x state x viewport x browser group (both themes) goes to one
 * shard so the light/dark identity check still sees both twins. Each browser is its own group, so
 * a matrix can spread engines across jobs. Groups are dealt round-robin in planned order, so the
 * split is deterministic and no shard holds more than one group beyond another.
 */
export function assignShards(
  jobs: readonly { route: string; state: { name: string }; viewport: number; browser?: string }[],
  total: number,
): number[] {
  const groups = new Map<string, number>()
  return jobs.map((job) => {
    const key = JSON.stringify([job.route, job.state.name, job.viewport, job.browser])
    if (!groups.has(key)) groups.set(key, groups.size)
    return ((groups.get(key) as number) % total) + 1
  })
}

export const OTHER_SHARD = 'Captured by another shard'

/** Shards must have come from the same code, app config and browser to form one run. */
const provenanceKey = (p?: Provenance): string =>
  JSON.stringify(p && { ...p, dirty: null, policy: Object.entries(p.policy).sort() })

function checkShards(runs: RunRecord[]): ShardInfo[] {
  const shards = runs.map((r, i) => {
    if (!r.shard)
      throw new Error(`Run ${r.id} (argument ${i + 1}) is not a shard; capture it with --shard.`)
    return r.shard
  })
  const total = shards[0]?.total as number
  if (shards.some((s) => s.total !== total))
    throw new Error(
      `Shards disagree on the shard total: ${shards.map((s) => `${s.index}/${s.total}`).join(', ')}.`,
    )
  const seen = new Set<number>()
  for (const s of shards) {
    if (seen.has(s.index)) throw new Error(`Shard ${s.index}/${total} was given twice.`)
    seen.add(s.index)
  }
  const missing = Array.from({ length: total }, (_, i) => i + 1).filter((i) => !seen.has(i))
  if (missing.length)
    throw new Error(
      `Missing shard${missing.length > 1 ? 's' : ''} ${missing.map((i) => `${i}/${total}`).join(', ')}.`,
    )
  if (new Set(runs.map((r) => provenanceKey(r.provenance))).size > 1 || !runs[0]?.provenance)
    throw new Error(
      'Shards disagree on provenance (manifest, browser, platform or capture policy), or lack it.',
    )
  return shards
}

/** Combine shard run directories into one new run under `root` and make it latest. */
export function mergeShards(
  root: string,
  dirs: string[],
  carry?: { id: string; tiles: Tile[]; review: ReturnType<typeof loadReview> } | null,
): { run: RunRecord; dir: string } {
  const runs = dirs.map((d) => loadRun(d))
  checkShards(runs)
  const owner = new Map<string, number>()
  const tiles: Tile[] = []
  runs.forEach((r, i) => {
    for (const t of r.tiles) {
      if (owner.has(t.id))
        throw new Error(
          `Tile ${t.id} is in shard ${runs[owner.get(t.id) as number]?.shard?.index} and ${r.shard?.index}.`,
        )
      owner.set(t.id, i)
      tiles.push(t)
    }
  })
  const [first] = runs as [RunRecord, ...RunRecord[]]
  // What each shard set out to cover, ignoring which shard did it. A --routes filter shows here.
  const inPlan = (c: CoverageEntry): boolean =>
    c.outcome === 'captured' || c.outcome === 'failed' || c.reason === OTHER_SHARD
  const planned = (r: RunRecord): string =>
    JSON.stringify(
      r.coverage?.map((c) => (inPlan(c) ? [c.id] : [c.id, c.outcome, c.reason ?? null])),
    )
  if (runs.some((r) => planned(r) !== planned(first)))
    throw new Error(
      'Shards planned different tiles; capture every shard with the same --routes and manifest.',
    )
  const orphans = first.coverage?.filter((c) => inPlan(c) && !owner.has(c.id)) ?? []
  if (orphans.length)
    throw new Error(
      `No shard captured ${orphans.map((c) => c.id).join(', ')}; capture every shard with the same --routes and manifest.`,
    )
  // Unsharded capture lists tiles in planned order; keep that so the merged run is identical.
  const order = new Map(first.coverage?.map((c, i) => [c.id, i]))
  tiles.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0))
  const coverage = first.coverage?.map((entry): CoverageEntry => {
    const at = owner.get(entry.id)
    const own = at === undefined ? undefined : runs[at]?.coverage?.find((c) => c.id === entry.id)
    return own ?? entry
  })
  const startedAt = new Date()
  const dir = createRunDirectory(root, startedAt)
  const id = basename(dir)
  // Only the evidence: a shard's own comparison would describe that shard alone.
  for (const tile of tiles) {
    const from = dirs[owner.get(tile.id) as number] as string
    for (const name of [tile.file, ariaFileFor(tile.file)])
      if (existsSync(join(from, name))) cpSync(join(from, name), join(dir, name))
  }
  const run: RunRecord = {
    ...first,
    id,
    startedAt: new Date(Math.min(...runs.map((r) => Date.parse(r.startedAt)))).toISOString(),
    finishedAt: new Date(Math.max(...runs.map((r) => Date.parse(r.finishedAt)))).toISOString(),
    tiles,
    coverage,
    provenance: first.provenance && {
      ...first.provenance,
      dirty: runs.some((r) => r.provenance?.dirty) ? true : first.provenance.dirty,
    },
  }
  delete run.shard
  writeJson(join(dir, 'run.json'), run)
  if (carry) {
    const carried = carryReview(carry.tiles, carry.review, tiles)
    if (Object.keys(carried.tiles).length) writeJson(join(dir, 'review.json'), carried)
  }
  setLatest(root, id)
  return { run, dir }
}
