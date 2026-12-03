import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildHandoff,
  cropAroundAnchor,
  type GhRunner,
  HANDOFF_MARKER,
  postPrComment,
  renderHandoffMarkdown,
} from '../src/lib/handoff.ts'
import { sha256 } from '../src/lib/hash.ts'
import type { HandoffBrief, ReviewFile, RunRecord, Tile } from '../src/lib/types.ts'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

const png = (shade: number, width = 800, height = 600): Buffer => {
  const p = new PNG({ width, height })
  p.data.fill(shade)
  return PNG.sync.write(p)
}

const tile = (id: string, over: Partial<Tile> = {}): Tile => ({
  id,
  file: `${id}.png`,
  route: `/${id}`,
  path: `/${id}`,
  state: 'ideal',
  viewport: 1280,
  theme: 'light',
  status: 200,
  consoleErrors: [],
  pageErrors: [],
  overflowX: false,
  blankRegions: { count: 0, boxes: [] },
  brokenImages: [],
  textClipped: [],
  ...over,
})

/**
 * 4 tiles: a = rejected with anchor, b = rejected without anchor, c = approved,
 * d = pending with a console error (flagged). Tile a also has a baseline.
 */
function fixture(): {
  root: string
  dir: string
  run: RunRecord
  review: ReviewFile
  hashA: string
} {
  const root = mkdtempSync(join(tmpdir(), 'spine-handoff-'))
  dirs.push(root)
  const dir = join(root, '.design-spine/runs/run-1')
  mkdirSync(dir, { recursive: true })
  mkdirSync(join(root, '.design-spine/baselines'), { recursive: true })
  const bytes = png(10)
  for (const id of ['a', 'b', 'c', 'd']) writeFileSync(join(dir, `${id}.png`), bytes)
  writeFileSync(join(root, '.design-spine/baselines/a.png'), png(200))
  const hashA = sha256(bytes)
  const run: RunRecord = {
    id: 'run-1',
    startedAt: '2026-11-01T10:00:00Z',
    finishedAt: '2026-11-01T10:01:00Z',
    baseUrl: 'http://localhost:3000',
    tiles: [
      tile('a', { imageHash: hashA, state: 'empty', theme: 'dark', viewport: 390 }),
      tile('b'),
      tile('c'),
      tile('d', { consoleErrors: ['boom'] }),
    ],
  }
  const review: ReviewFile = {
    tiles: {
      a: {
        decision: 'reject',
        note: 'Card padding is too tight.',
        updatedAt: '2026-11-01T11:00:00Z',
        anchor: { x: 120, y: 340, imageHash: hashA },
      },
      b: { decision: 'reject', note: '', updatedAt: '2026-11-01T11:00:00Z' },
      c: { decision: 'approve', note: '', updatedAt: '2026-11-01T11:00:00Z' },
    },
  }
  return { root, dir, run, review, hashA }
}

describe('buildHandoff', () => {
  it('lists only the rejected tiles by default and adds flagged pending ones on request', () => {
    const { root, dir, run, review } = fixture()
    const base = buildHandoff({ root, dir, run, review })
    expect(base.tiles.map((t) => t.id)).toEqual(['a', 'b'])
    const md = renderHandoffMarkdown(base)
    expect(md).toContain('/a')
    expect(md).toContain('/b')
    expect(md).not.toContain('/c')
    expect(md).not.toContain('/d')

    const withFlagged = buildHandoff({ root, dir, run, review, includeFlagged: true })
    expect(withFlagged.tiles.map((t) => t.id)).toEqual(['a', 'b', 'd'])
    expect(withFlagged.tiles[2]).toMatchObject({
      id: 'd',
      decision: 'pending',
      findings: ['1 console error'],
    })
  })

  it('carries route, state, viewport, theme, paths, note, anchor, findings and baseline', () => {
    const { root, dir, run, review } = fixture()
    const [a, b] = buildHandoff({ root, dir, run, review }).tiles
    expect(a).toEqual({
      id: 'a',
      route: '/a',
      state: 'empty',
      viewport: 390,
      theme: 'dark',
      decision: 'reject',
      screenshot: join(dir, 'a.png'),
      note: 'Card padding is too tight.',
      anchor: { x: 120, y: 340, stale: false },
      findings: [],
      baseline: join(root, '.design-spine/baselines/a.png'),
    })
    expect(b).toMatchObject({ note: '', anchor: null, baseline: null })
  })

  it('reports a stale anchor instead of dropping it', () => {
    const { root, dir, run, review } = fixture()
    // Screenshot bytes changed after the note was pinned.
    writeFileSync(join(dir, 'a.png'), png(99))
    const brief = buildHandoff({ root, dir, run, review })
    expect(brief.tiles[0]?.anchor).toEqual({ x: 120, y: 340, stale: true })
    const md = renderHandoffMarkdown(brief)
    expect(md).toMatch(/stale/i)
    expect(md).toContain('x=120')
  })

  it('treats a missing screenshot as a stale anchor', () => {
    const { root, dir, run, review } = fixture()
    rmSync(join(dir, 'a.png'))
    expect(buildHandoff({ root, dir, run, review }).tiles[0]?.anchor?.stale).toBe(true)
  })

  it('produces JSON that round-trips as the exported HandoffBrief type', () => {
    const { root, dir, run, review } = fixture()
    const brief: HandoffBrief = buildHandoff({ root, dir, run, review, includeFlagged: true })
    const parsed: HandoffBrief = JSON.parse(JSON.stringify(brief))
    expect(parsed).toEqual(brief)
    expect(parsed.runId).toBe('run-1')
    expect(parsed.includeFlagged).toBe(true)
    for (const t of parsed.tiles) {
      expect(typeof t.id).toBe('string')
      expect(['reject', 'pending']).toContain(t.decision)
      expect(Array.isArray(t.findings)).toBe(true)
    }
  })

  it('says so when nothing is rejected', () => {
    const { root, dir, run } = fixture()
    const md = renderHandoffMarkdown(buildHandoff({ root, dir, run, review: { tiles: {} } }))
    expect(md).toMatch(/no rejected/i)
  })
})

describe('cropAroundAnchor', () => {
  it('crops a window centered on the anchor, clamped inside the image', () => {
    const mid = PNG.sync.read(cropAroundAnchor(png(10), { x: 400, y: 300 }, 400, 300))
    expect([mid.width, mid.height]).toEqual([400, 300])
    const corner = PNG.sync.read(cropAroundAnchor(png(10), { x: 5, y: 5 }, 400, 300))
    expect([corner.width, corner.height]).toEqual([400, 300])
    const small = PNG.sync.read(cropAroundAnchor(png(10, 100, 80), { x: 50, y: 40 }, 400, 300))
    expect([small.width, small.height]).toEqual([100, 80])
  })
})

describe('postPrComment', () => {
  /** Fake gh with an in-memory comment list so a second run can find the first. */
  function fakeGh(opts: { authed?: boolean } = {}): {
    gh: GhRunner
    comments: string[]
    calls: string[][]
  } {
    const comments: string[] = []
    const calls: string[][] = []
    const gh: GhRunner = (args, input) => {
      calls.push(args)
      const ok = (stdout = ''): ReturnType<GhRunner> => ({ status: 0, stdout, stderr: '' })
      if (args[0] === 'auth')
        return opts.authed === false ? { status: 1, stdout: '', stderr: 'no' } : ok()
      if (args[0] === 'pr' && args[1] === 'view')
        return ok(
          JSON.stringify({
            comments: comments.map((body, i) => ({
              body,
              url: `https://github.com/o/r/pull/7#issuecomment-${1000 + i}`,
            })),
          }),
        )
      if (args[0] === 'pr' && args[1] === 'comment') {
        comments.push(input ?? '')
        return ok()
      }
      if (args[0] === 'api') {
        const id = Number(/comments\/(\d+)/.exec(args.join(' '))?.[1])
        const body = args.find((a) => a.startsWith('body='))?.slice(5) ?? ''
        comments[id - 1000] = body
        return ok()
      }
      return { status: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` }
    }
    return { gh, comments, calls }
  }

  it('leaves exactly one comment after running twice', () => {
    const { gh, comments } = fakeGh()
    expect(postPrComment(7, 'first', gh)).toBe('created')
    expect(postPrComment(7, 'second', gh)).toBe('updated')
    expect(comments).toHaveLength(1)
    expect(comments[0]).toContain(HANDOFF_MARKER)
    expect(comments[0]).toContain('second')
    expect(comments[0]).not.toContain('first')
  })

  it('does not touch comments that lack the marker', () => {
    const { gh, comments } = fakeGh()
    comments.push('unrelated human comment')
    postPrComment(7, 'brief', gh)
    expect(comments).toHaveLength(2)
    expect(comments[0]).toBe('unrelated human comment')
  })

  it('refuses when gh is missing', () => {
    const gh: GhRunner = () => ({
      status: null,
      stdout: '',
      stderr: '',
      error: Object.assign(new Error('x'), { code: 'ENOENT' }),
    })
    expect(() => postPrComment(7, 'x', gh)).toThrow(/gh.*not (found|installed)/i)
  })

  it('refuses when gh is not authenticated, without posting', () => {
    const { gh, comments, calls } = fakeGh({ authed: false })
    expect(() => postPrComment(7, 'x', gh)).toThrow(/gh auth login/)
    expect(comments).toHaveLength(0)
    expect(calls.every((c) => c[0] === 'auth')).toBe(true)
  })
})

describe('written brief files', () => {
  it('markdown starts with agent instructions', () => {
    const { root, dir, run, review } = fixture()
    const md = renderHandoffMarkdown(buildHandoff({ root, dir, run, review }))
    expect(md).toMatch(/^# Fix 2 rejected screens/)
    expect(md).toContain('Card padding is too tight.')
    writeFileSync(join(root, 'brief.md'), md)
    expect(readFileSync(join(root, 'brief.md'), 'utf8')).toBe(md)
  })
})
