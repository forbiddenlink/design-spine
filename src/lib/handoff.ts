import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { sha256 } from './hash.ts'
import { baselinesDir, containedPng, flagReasons } from './runs.ts'
import type {
  HandoffAnchor,
  HandoffBrief,
  HandoffTile,
  ReviewEntry,
  ReviewFile,
  RunRecord,
  Tile,
} from './types.ts'

export const HANDOFF_MARKER = '<!-- design-spine-handoff -->'
export const CROP_WIDTH = 400
export const CROP_HEIGHT = 300

/**
 * Whether a pinned note still points at the screenshot it was written on. A screenshot that is
 * missing, unreadable or hashed differently makes the anchor stale; it is never dropped.
 */
export function anchorOf(
  dir: string,
  tile: Tile,
  anchor: ReviewEntry['anchor'],
): HandoffAnchor | null {
  if (!anchor) return null
  let stale = true
  const path = tile.error ? null : containedPng(dir, tile.file)
  if (path) {
    try {
      stale = sha256(readFileSync(path)) !== anchor.imageHash
    } catch {}
  }
  return { x: anchor.x, y: anchor.y, stale }
}

export interface BuildHandoffOptions {
  root: string
  dir: string
  run: RunRecord
  review: ReviewFile
  includeFlagged?: boolean
}

/** Rejected tiles (plus flagged pending ones on request) with everything an agent needs to fix them. */
export function buildHandoff(o: BuildHandoffOptions): HandoffBrief {
  const includeFlagged = o.includeFlagged ?? false
  const bdir = baselinesDir(o.root)
  const tiles: HandoffTile[] = []
  for (const tile of o.run.tiles) {
    const entry = o.review.tiles[tile.id]
    const findings = flagReasons(tile)
    const rejected = entry?.decision === 'reject'
    const flaggedPending = includeFlagged && !entry?.decision && findings.length > 0
    if (!rejected && !flaggedPending) continue
    const baseline = join(bdir, tile.file)
    tiles.push({
      id: tile.id,
      route: tile.route,
      state: tile.state,
      viewport: tile.viewport,
      theme: tile.theme,
      ...(tile.browser ? { browser: tile.browser } : {}),
      decision: rejected ? 'reject' : 'pending',
      screenshot: containedPng(o.dir, tile.file) ? join(o.dir, tile.file) : null,
      note: entry?.note ?? '',
      anchor: anchorOf(o.dir, tile, entry?.anchor),
      findings,
      baseline: existsSync(baseline) ? baseline : null,
    })
  }
  return { runId: o.run.id, includeFlagged, tiles }
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

export function renderHandoffMarkdown(brief: HandoffBrief): string {
  const { tiles } = brief
  if (!tiles.length) {
    const scope = brief.includeFlagged ? 'rejected or flagged' : 'rejected'
    return `# No ${scope} screens\n\nRun \`${brief.runId}\` has no ${scope} screens. Nothing to fix.\n`
  }
  const lines = [
    brief.includeFlagged
      ? `# Fix ${plural(tiles.length, 'screen')} (rejected or flagged)`
      : `# Fix ${plural(tiles.length, 'rejected screen')}`,
    '',
    `Run \`${brief.runId}\`. For each screen below, open the screenshot, find the problem described in the reviewer's note and the automatic findings, fix it in the source, and keep the other screens unchanged. When a baseline is listed, it is the last approved look. A note pinned to a location points at that spot in the screenshot, in image pixels.`,
  ]
  tiles.forEach((t, i) => {
    lines.push(
      '',
      `## ${i + 1}. ${t.route} (${t.state}, ${t.viewport}px, ${t.theme}${t.browser && t.browser !== 'chromium' ? `, ${t.browser}` : ''})`,
      '',
      `- Tile: \`${t.id}\` (${t.decision === 'reject' ? 'rejected' : 'pending, flagged by automatic checks'})`,
      t.screenshot ? `- Screenshot: \`${t.screenshot}\`` : '- Screenshot: missing from the run',
    )
    if (t.baseline) lines.push(`- Baseline: \`${t.baseline}\``)
    if (t.crop) lines.push(`- Crop around the pin: \`${t.crop}\``)
    if (t.anchor)
      lines.push(
        `- Pinned at: x=${t.anchor.x}, y=${t.anchor.y} (image pixels)${
          t.anchor.stale
            ? ' (STALE: the screenshot changed or is missing since this note was pinned, so the spot may be wrong; use the note text)'
            : ''
        }`,
      )
    if (t.note.trim())
      lines.push(
        '- Note:',
        ...t.note
          .trim()
          .split('\n')
          .map((l) => `  > ${l}`),
      )
    else lines.push('- Note: none written')
    if (t.findings.length) lines.push('- Automatic findings:', ...t.findings.map((f) => `  - ${f}`))
  })
  return `${lines.join('\n')}\n`
}

/** Crop a window centered on the anchor, shifted to stay inside the image and shrunk to fit it. */
export function cropAroundAnchor(
  bytes: Buffer,
  anchor: { x: number; y: number },
  width = CROP_WIDTH,
  height = CROP_HEIGHT,
): Buffer {
  const src = PNG.sync.read(bytes)
  const w = Math.min(width, src.width)
  const h = Math.min(height, src.height)
  const left = Math.max(0, Math.min(src.width - w, Math.round(anchor.x - w / 2)))
  const top = Math.max(0, Math.min(src.height - h, Math.round(anchor.y - h / 2)))
  const out = new PNG({ width: w, height: h })
  PNG.bitblt(src, out, left, top, w, h, 0, 0)
  return PNG.sync.write(out)
}

export interface GhResult {
  status: number | null
  stdout: string
  stderr: string
  error?: Error
}
export type GhRunner = (args: string[], input?: string) => GhResult

export const runGh: GhRunner = (args, input) => {
  const r = spawnSync('gh', args, { input, encoding: 'utf8' })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', error: r.error }
}

/**
 * Post the brief on a pull request, editing this tool's earlier comment (found by its marker) so
 * repeated runs leave one comment. Never uploads images.
 */
export function postPrComment(
  pr: number,
  markdown: string,
  gh: GhRunner = runGh,
): 'created' | 'updated' {
  const auth = gh(['auth', 'status'])
  if ((auth.error as NodeJS.ErrnoException | undefined)?.code === 'ENOENT')
    throw new Error('gh was not found. Install the GitHub CLI to use --pr.')
  if (auth.status !== 0) throw new Error('gh is not authenticated. Run `gh auth login` first.')
  const body = `${HANDOFF_MARKER}\n${markdown}`
  const view = gh(['pr', 'view', String(pr), '--json', 'comments'])
  if (view.status !== 0)
    throw new Error(`Could not read PR #${pr}: ${view.stderr.trim() || 'gh pr view failed'}`)
  const comments = (JSON.parse(view.stdout || '{}').comments ?? []) as {
    body: string
    url: string
  }[]
  const existing = comments.filter((c) => c.body.includes(HANDOFF_MARKER)).pop()
  const id = existing ? /issuecomment-(\d+)/.exec(existing.url)?.[1] : undefined
  const result = id
    ? gh([
        'api',
        '--method',
        'PATCH',
        `repos/{owner}/{repo}/issues/comments/${id}`,
        '-f',
        `body=${body}`,
      ])
    : gh(['pr', 'comment', String(pr), '--body-file', '-'], body)
  if (result.status !== 0)
    throw new Error(`gh could not post the comment: ${result.stderr.trim() || 'unknown error'}`)
  return id ? 'updated' : 'created'
}
