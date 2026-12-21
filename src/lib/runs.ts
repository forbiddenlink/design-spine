import { randomUUID } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'
import { sha256 } from './hash.ts'
import { BROWSERS, runIdFromDate } from './names.ts'
import type { CritiqueFile, ReviewFile, RunRecord, Tile } from './types.ts'

export const spineDir = (root: string): string => join(root, '.design-spine')

/**
 * The real path of a `.png` inside `root`, or null when it is missing, not a PNG, or resolves
 * (through `..` or a symlink) outside `root`. Every reader of tile screenshots goes through this.
 */
export function containedPng(root: string, file: string): string | null {
  try {
    if (!file.endsWith('.png') || !existsSync(root)) return null
    const canonicalRoot = realpathSync(root)
    const path = resolve(canonicalRoot, file)
    if (!path.startsWith(canonicalRoot + sep) || !existsSync(path)) return null
    const canonical = realpathSync(path)
    return canonical.startsWith(canonicalRoot + sep) ? canonical : null
  } catch {
    return null
  }
}
export const runsDir = (root: string): string => join(spineDir(root), 'runs')

/** Reserve a fresh directory before writing any evidence, even for simultaneous captures. */
export function createRunDirectory(root: string, startedAt: Date): string {
  const parent = runsDir(root)
  mkdirSync(parent, { recursive: true })
  const dir = join(parent, runIdFromDate(startedAt))
  try {
    mkdirSync(dir)
    return dir
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    return mkdtempSync(`${dir}-`)
  }
}

export const baselinesDir = (root: string): string => join(spineDir(root), 'baselines')

export function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    return null
  }
}

/**
 * Read a state file the gate depends on. A missing file is null; a file that exists
 * but does not parse throws, so callers never mistake corruption for a fresh start.
 */
export function readStateJson<T>(path: string): T | null {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T
  } catch {
    throw new Error(`Invalid ${path}. Preserve the file and repair or remove it, then retry.`)
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * Read baselines/manifest.json. A missing file is an empty manifest; a file whose JSON
 * has the wrong shape throws like a corrupt one, so callers never hit a raw TypeError.
 */
export function loadBaselineManifest<T = unknown>(path: string): { tiles: Record<string, T> } {
  const raw = readStateJson<unknown>(path)
  if (raw === null && !existsSync(path)) return { tiles: {} }
  if (!isPlainObject(raw) || !isPlainObject(raw.tiles))
    throw new Error(`Invalid ${path}. Preserve the file and repair or remove it, then retry.`)
  return { tiles: raw.tiles as Record<string, T> }
}

/** Atomic write so a crashing writer never leaves half a JSON file. */
export function writeJson(path: string, data: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`)
  renameSync(tmp, path)
}

const latestFile = (root: string): string => join(spineDir(root), 'latest.txt')
function readLatestFile(root: string): string {
  try {
    return readFileSync(latestFile(root), 'utf8').trim()
  } catch {
    return ''
  }
}

export function resolveRunDir(root: string, run = 'latest'): string {
  const rd = runsDir(root)
  if (run === 'latest') {
    const pointed = readLatestFile(root)
    if (pointed && existsSync(join(rd, pointed, 'run.json'))) return join(rd, pointed)
    const link = join(spineDir(root), 'latest')
    if (existsSync(join(link, 'run.json'))) return realpathSync(link)
    // A hard-killed capture leaves a run dir without run.json; never pick that one.
    const all = existsSync(rd)
      ? readdirSync(rd)
          .filter((id) => existsSync(join(rd, id, 'run.json')))
          .sort()
      : []
    const last = all[all.length - 1]
    if (!last) throw new Error('No runs found. Run `spine capture` first.')
    return join(rd, last)
  }
  const p = existsSync(run) ? run : join(rd, run)
  if (!existsSync(join(p, 'run.json'))) throw new Error(`Run not found: ${run}`)
  return p
}

export function setLatest(root: string, runId: string): void {
  const link = join(spineDir(root), 'latest')
  const tmp = `${link}.${randomUUID()}.tmp`
  try {
    try {
      symlinkSync(join('runs', runId), tmp)
    } catch {
      // Windows and some network filesystems do not support symlinks.
      writeFileSync(tmp, `${runId}\n`)
      renameSync(tmp, latestFile(root))
      return
    }
    renameSync(tmp, link)
    rmSync(latestFile(root), { force: true })
  } finally {
    rmSync(tmp, { force: true })
  }
}

export const loadRun = (dir: string): RunRecord => {
  const path = join(dir, 'run.json')
  const r = readStateJson<RunRecord>(path)
  if (r === null && !existsSync(path)) throw new Error(`Missing run.json in ${dir}`)
  // Callers index r.tiles directly, so a parseable file with the wrong shape is corruption too.
  if (!isPlainObject(r) || (r.tiles !== undefined && !Array.isArray(r.tiles)))
    throw new Error(`Invalid ${path}. Preserve the file and repair or remove it, then retry.`)
  r.tiles ??= []
  for (const tile of r.tiles) {
    if (!isPlainObject(tile)) throw new Error(`Invalid tile in ${join(dir, 'run.json')}`)
    // Tile files are joined onto run and baseline dirs; only plain capture names are allowed.
    if (typeof tile.file !== 'string' || !/^[A-Za-z0-9[\]._-]+\.png$/.test(tile.file))
      throw new Error(`Invalid tile file in ${join(dir, 'run.json')}: ${String(tile.file)}`)
    // A merged or downloaded run.json is input: ids become file names and browsers pick engines.
    if (
      // Ids name crop files and review keys, so they share the capture-name alphabet (no `/`).
      typeof tile.id !== 'string' ||
      !/^[A-Za-z0-9[\]._-]+$/.test(tile.id) ||
      (tile.browser !== undefined && !BROWSERS.includes(tile.browser))
    )
      throw new Error(`Invalid tile ${String(tile.id)} in ${join(dir, 'run.json')}`)
  }
  return r
}
export const loadReview = (dir: string): ReviewFile => {
  const path = join(dir, 'review.json')
  if (!existsSync(path)) return { tiles: {} }
  const review = readJson<ReviewFile>(path)
  if (!review?.tiles || typeof review.tiles !== 'object' || Array.isArray(review.tiles)) {
    throw new Error(
      'Invalid review.json. Preserve the file and repair it before saving more reviews.',
    )
  }
  for (const entry of Object.values(review.tiles)) {
    if (
      !entry ||
      !['approve', 'reject', null].includes(entry.decision) ||
      typeof entry.note !== 'string' ||
      (entry.anchor !== undefined &&
        (!entry.anchor ||
          !Number.isFinite(entry.anchor.x) ||
          !Number.isFinite(entry.anchor.y) ||
          entry.anchor.x < 0 ||
          entry.anchor.y < 0 ||
          !/^[a-f0-9]{64}$/.test(entry.anchor.imageHash)))
    ) {
      throw new Error(
        'Invalid review.json entry. Preserve the file and repair it before saving more reviews.',
      )
    }
  }
  return review
}
export const loadCritique = (dir: string): CritiqueFile | null =>
  readJson<CritiqueFile>(join(dir, 'critique.json'))

export const runIdOf = (dir: string): string => basename(dir)

/** Why a tile needs a look, in the order the review UI lists them. Empty means checks clear. */
export function flagReasons(t: Tile): string[] {
  const f: string[] = []
  const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`
  if (t.error) f.push(`capture failed: ${t.error}`)
  if (t.accessibility?.error) f.push(t.accessibility.error)
  if (t.accessibility?.violations.length)
    f.push(plural(t.accessibility.violations.length, 'accessibility finding'))
  if (t.stability === 'unstable') f.push('capture did not stabilize')
  if (t.status === 0 && !t.error) f.push('no response')
  if (t.expectedStatus) {
    if (t.status && t.status !== t.expectedStatus)
      f.push(`HTTP ${t.status}, expected ${t.expectedStatus}`)
  } else if (t.status >= 400) f.push(`HTTP ${t.status}`)
  if (t.overflowX)
    f.push(
      t.overflowOffenders?.[0]
        ? `horizontal overflow from ${t.overflowOffenders[0].selector} (${t.overflowOffenders[0].cssWidth ?? t.overflowOffenders[0].box.w}px wide)`
        : 'horizontal overflow',
    )
  if (t.blankRegions?.count) f.push(plural(t.blankRegions.count, 'blank region'))
  if (t.brokenImages?.length) f.push(plural(t.brokenImages.length, 'broken image'))
  if (t.consoleErrors?.length) f.push(plural(t.consoleErrors.length, 'console error'))
  if (t.pageErrors?.length) f.push(plural(t.pageErrors.length, 'page error'))
  if (t.requestErrors?.length) f.push(plural(t.requestErrors.length, 'failed request'))
  if (t.redirectedTo) f.push(`redirected to ${t.redirectedTo}`)
  return f
}

/** Keep error details comparable without copying page text or URLs into committed baselines. */
export function baselineFindings(tile: Tile): string[] {
  const reasons = flagReasons(tile)
  const details = [
    ...(tile.consoleErrors ?? []).map((text) => ['console', text]),
    ...(tile.pageErrors ?? []).map((text) => ['page', text]),
    ...(tile.brokenImages ?? []).map((url) => ['image', url]),
    ...(tile.requestErrors ?? []).map((r) => [
      'request',
      r.url,
      r.resourceType,
      r.status,
      r.failure,
    ]),
  ]
  if (details.length) {
    const ordered = details.map((entry) => JSON.stringify(entry)).sort()
    reasons.push(`error details: ${sha256(JSON.stringify(ordered))}`)
  }
  return reasons
}

export const isFlagged = (t: Tile): boolean => flagReasons(t).length > 0

/** Decision and finding counts for one run, as status, the MCP server and the report show them. */
export function summarizeRun(
  run: RunRecord,
  review: ReviewFile,
): { tiles: number; approved: number; rejected: number; pending: number; flagged: number } {
  const counts = { tiles: run.tiles.length, approved: 0, rejected: 0, pending: 0, flagged: 0 }
  for (const t of run.tiles) {
    const decision = review.tiles[t.id]?.decision
    if (decision === 'approve') counts.approved++
    else if (decision === 'reject') counts.rejected++
    else counts.pending++
    if (isFlagged(t)) counts.flagged++
  }
  return counts
}

/** Total bytes under a directory; symlinks are not followed. */
function dirBytes(path: string): number {
  let total = 0
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const full = join(path, entry.name)
    if (entry.isDirectory()) total += dirBytes(full)
    else if (entry.isFile()) total += statSync(full).size
  }
  return total
}

/**
 * Old runs to delete: everything but the newest `keep` (by id, which sorts by capture time) and
 * whatever `latest` points at. Baselines are copies, so promoted evidence never depends on a run.
 */
export function pruneCandidates(
  root: string,
  keep: number,
): { id: string; dir: string; bytes: number }[] {
  const rd = runsDir(root)
  if (!existsSync(rd)) return []
  let latest: string | null = null
  try {
    latest = basename(realpathSync(resolveRunDir(root, 'latest')))
  } catch {}
  const ids = readdirSync(rd, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  return ids
    .slice(0, Math.max(0, ids.length - keep))
    .filter((id) => id !== latest)
    .map((id) => ({ id, dir: join(rd, id), bytes: dirBytes(join(rd, id)) }))
}
