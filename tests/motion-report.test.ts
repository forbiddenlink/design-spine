import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { loadMotionReport, motionClipPath } from '../src/lib/motion.ts'

function project(motion?: unknown, clips: string[] = []): string {
  const root = mkdtempSync(join(tmpdir(), 'spine-motion-'))
  const run = join(root, '.design-spine/runs/r1')
  mkdirSync(run, { recursive: true })
  const dir = join(root, '.design-spine/motion')
  mkdirSync(dir, { recursive: true })
  if (motion !== undefined) writeFileSync(join(dir, 'motion.json'), JSON.stringify(motion))
  for (const c of clips) writeFileSync(join(dir, c), 'webm')
  return run
}

const summary = {
  frames: { frames: 60, p50: 16.7, p95: 16.8, p99: 16.8, worst: 16.8, dropped: 0 },
  longFrames: 1,
  blockingMs: 0,
  worstLongFrameMs: 90,
  worstLongFrame: { phase: 'loading', scriptMs: 0 },
  cls: 0.04,
  runs: 3,
  maxLongFrameMs: 90,
}

it('reads the project motion report next to the run history, clips as bare file names', () => {
  const run = project(
    {
      measuredAt: '2026-12-02T10:00:00Z',
      runs: 3,
      profile: 'phone',
      cpuSlowdown: 4,
      pages: [
        { route: '/', url: 'http://x/', summary, issues: [], video: '/abs/elsewhere/home.webm' },
        { route: '/bad', url: 'http://x/bad', issues: [], error: 'timeout' },
      ],
    },
    ['home.webm'],
  )
  const report = loadMotionReport(run)
  expect(report?.measuredAt).toBe('2026-12-02T10:00:00Z')
  expect(report).toMatchObject({ profile: 'phone', cpuSlowdown: 4 })
  expect(loadMotionReport(project({ pages: [] }))).toMatchObject({
    profile: 'desktop',
    cpuSlowdown: 1,
  })
  expect(report?.pages[0]).toMatchObject({ route: '/', clip: 'home.webm', summary })
  expect(report?.pages[1]).toMatchObject({ route: '/bad', error: 'timeout' })
  expect(report?.pages[1]?.clip).toBeUndefined()
})

it('returns null when motion has not been run or the file is unreadable', () => {
  expect(loadMotionReport(project())).toBeNull()
  const run = project()
  writeFileSync(join(run, '../../motion/motion.json'), '{"pages":')
  expect(loadMotionReport(run)).toBeNull()
})

it('serves only clips the report lists, and never a path outside the motion folder', () => {
  const run = project(
    { measuredAt: '', runs: 1, pages: [{ route: '/', issues: [], video: 'x/home.webm' }] },
    ['home.webm', 'other.webm'],
  )
  expect(motionClipPath(run, 'home.webm')).toMatch(/motion\/home\.webm$/)
  expect(motionClipPath(run, 'other.webm')).toBeNull()
  expect(motionClipPath(run, '../runs/r1/run.json')).toBeNull()
  expect(motionClipPath(run, 'home.mp4')).toBeNull()
})
