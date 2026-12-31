import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { assignShards, mergeShards, parseShard } from '../src/lib/shard.ts'
import type { Provenance, RunRecord, ShardInfo } from '../src/lib/types.ts'

describe('parseShard', () => {
  it('reads index/total', () => {
    expect(parseShard('2/3')).toEqual({ index: 2, total: 3 })
    expect(parseShard('1/1')).toEqual({ index: 1, total: 1 })
  })
  it.each(['0/2', '3/2', 'a/b', '1', '1/0', '-1/2', '1/2/3', ''])('rejects %j', (value) => {
    expect(() => parseShard(value)).toThrow(/--shard must look like/)
  })
})

const job = (route: string, state: string, viewport: number, theme: string) => ({
  route,
  state: { name: state },
  viewport,
  theme,
})

describe('assignShards', () => {
  const jobs = ['/a', '/b', '/c', '/d', '/e'].flatMap((r) =>
    [390, 1280].flatMap((v) => ['light', 'dark'].map((t) => job(r, 'ideal', v, t))),
  )

  it('is deterministic and puts every job in exactly one valid shard', () => {
    const first = assignShards(jobs, 3)
    expect(assignShards(jobs, 3)).toEqual(first)
    expect(first).toHaveLength(jobs.length)
    for (const s of first) expect([1, 2, 3]).toContain(s)
  })

  it('keeps light and dark of one route x state x viewport together', () => {
    const owners = assignShards(jobs, 3)
    const byGroup = new Map<string, Set<number>>()
    jobs.forEach((j, i) => {
      const key = `${j.route}|${j.viewport}`
      byGroup.set(key, (byGroup.get(key) ?? new Set()).add(owners[i] as number))
    })
    for (const shards of byGroup.values()) expect(shards.size).toBe(1)
  })

  it('balances groups within one', () => {
    const owners = assignShards(jobs, 3)
    const counts = [1, 2, 3].map((s) => owners.filter((o) => o === s).length / 2)
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1)
  })

  it('deals each browser of a route x state x viewport as its own group, themes together', () => {
    const multi = (['chromium', 'firefox'] as const).flatMap((browser) =>
      ['light', 'dark'].map((t) => ({ ...job('/a', 'ideal', 390, t), browser })),
    )
    const owners = assignShards(multi, 2)
    expect(owners).toEqual([1, 1, 2, 2])
  })

  it('splits a chromium-only plan the same whether or not browsers are named', () => {
    const named = jobs.map((j) => ({ ...j, browser: 'chromium' }))
    expect(assignShards(named, 3)).toEqual(assignShards(jobs, 3))
  })

  it('leaves a shard empty when there are more shards than groups', () => {
    expect(assignShards([job('/a', 'ideal', 390, 'light')], 4)).toEqual([1])
  })
})

describe('mergeShards refusals', () => {
  let root = ''
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  const provenance: Provenance = {
    commit: 'abc',
    dirty: false,
    browser: 'chromium 1',
    runtime: 'Node 22',
    platform: 'linux/x64',
    manifestHash: 'm1',
    policy: { animations: 'allow' },
  }
  const tile = (id: string) => ({ id, file: `${id}.png` })
  const coverage = ['a', 'b'].map((id) => ({
    id,
    route: `/${id}`,
    state: 'ideal',
    viewport: 390,
    theme: 'light' as const,
    outcome: 'planned' as const,
  }))

  function shardRun(name: string, shard: ShardInfo, own: string, patch: Partial<RunRecord> = {}) {
    const dir = join(root, 'in', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${own}.png`), own)
    const run: RunRecord = {
      schemaVersion: 2,
      id: name,
      startedAt: '2026-01-01T00:00:00.000Z',
      finishedAt: '2026-01-01T00:01:00.000Z',
      baseUrl: 'http://localhost',
      shard,
      tiles: [tile(own)] as RunRecord['tiles'],
      coverage: coverage.map((c) =>
        c.id === own
          ? { ...c, outcome: 'captured' as const }
          : { ...c, outcome: 'filtered' as const, reason: 'Captured by another shard' },
      ),
      provenance,
      ...patch,
    }
    writeFileSync(join(dir, 'run.json'), JSON.stringify(run))
    return dir
  }
  const setup = () => {
    root = mkdtempSync(join(tmpdir(), 'spine-shard-'))
  }

  it('merges complete, matching shards', () => {
    setup()
    const dirs = [
      shardRun('s2', { index: 2, total: 2 }, 'b'),
      shardRun('s1', { index: 1, total: 2 }, 'a'),
    ]
    const { run, dir } = mergeShards(root, dirs)
    expect(run.tiles.map((t) => t.id)).toEqual(['a', 'b'])
    expect(run.coverage?.map((c) => c.outcome)).toEqual(['captured', 'captured'])
    expect(run.shard).toBeUndefined()
    expect(readFileSync(join(dir, 'b.png'), 'utf8')).toBe('b')
  })

  it('carries review decisions only for tiles whose image is unchanged', () => {
    setup()
    const dirs = [
      shardRun('s1', { index: 1, total: 2 }, 'a', {
        tiles: [{ ...tile('a'), imageHash: 'same' }] as RunRecord['tiles'],
      }),
      shardRun('s2', { index: 2, total: 2 }, 'b', {
        tiles: [{ ...tile('b'), imageHash: 'new' }] as RunRecord['tiles'],
      }),
    ]
    const entry = {
      decision: 'approve' as const,
      note: 'ok',
      updatedAt: '2026-01-01T00:00:00.000Z',
    }
    const { dir } = mergeShards(root, dirs, {
      id: 'previous',
      tiles: [
        { ...tile('a'), imageHash: 'same' },
        { ...tile('b'), imageHash: 'old' },
      ] as RunRecord['tiles'],
      review: { tiles: { a: entry, b: entry } },
    })
    const review = JSON.parse(readFileSync(join(dir, 'review.json'), 'utf8'))
    expect(review).toEqual({ tiles: { a: entry } })
  })

  it('writes no review file when nothing carries', () => {
    setup()
    const dirs = [
      shardRun('s1', { index: 1, total: 2 }, 'a'),
      shardRun('s2', { index: 2, total: 2 }, 'b'),
    ]
    const { dir } = mergeShards(root, dirs, { id: 'previous', tiles: [], review: { tiles: {} } })
    expect(existsSync(join(dir, 'review.json'))).toBe(false)
  })

  it('refuses shards captured with different --routes', () => {
    setup()
    const narrowed = coverage.map((c) =>
      c.id === 'b'
        ? { ...c, outcome: 'filtered' as const, reason: 'Outside selected routes' }
        : { ...c, outcome: 'filtered' as const, reason: 'Captured by another shard' },
    )
    const dirs = [
      shardRun('x', { index: 1, total: 2 }, 'a'),
      shardRun('y', { index: 2, total: 2 }, 'b', { tiles: [], coverage: narrowed }),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/planned different tiles/)
  })

  it('refuses a tile that every shard left to another', () => {
    setup()
    const dirs = [
      shardRun('x', { index: 1, total: 2 }, 'a'),
      shardRun('y', { index: 2, total: 2 }, 'b', {
        tiles: [],
        coverage: coverage.map((c) => ({
          ...c,
          outcome: 'filtered' as const,
          reason: 'Captured by another shard',
        })),
      }),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/No shard captured b/)
  })

  it('copies screenshots and snapshots, never a shard comparison', () => {
    setup()
    const dirs = [
      shardRun('s1', { index: 1, total: 2 }, 'a'),
      shardRun('s2', { index: 2, total: 2 }, 'b'),
    ]
    writeFileSync(join(dirs[0] as string, 'a.aria.yml'), '- main')
    writeFileSync(join(dirs[0] as string, 'diff.json'), '{}')
    mkdirSync(join(dirs[0] as string, 'diff'))
    const { dir } = mergeShards(root, dirs)
    expect(readdirSync(dir).sort()).toEqual(['a.aria.yml', 'a.png', 'b.png', 'run.json'])
  })

  it('refuses a missing shard', () => {
    setup()
    const dirs = [
      shardRun('s1', { index: 1, total: 3 }, 'a'),
      shardRun('s3', { index: 3, total: 3 }, 'b'),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/Missing shard 2\/3/)
  })

  it('refuses a duplicated shard', () => {
    setup()
    const dirs = [
      shardRun('x', { index: 1, total: 2 }, 'a'),
      shardRun('y', { index: 1, total: 2 }, 'b'),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/given twice/)
  })

  it('refuses a mismatched shard total', () => {
    setup()
    const dirs = [
      shardRun('x', { index: 1, total: 2 }, 'a'),
      shardRun('y', { index: 2, total: 3 }, 'b'),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/disagree on the shard total/)
  })

  it('refuses a different manifest hash', () => {
    setup()
    const dirs = [
      shardRun('x', { index: 1, total: 2 }, 'a'),
      shardRun('y', { index: 2, total: 2 }, 'b', {
        provenance: { ...provenance, manifestHash: 'm2' },
      }),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/disagree on provenance/)
  })

  it('refuses a tile held by two shards', () => {
    setup()
    const dirs = [
      shardRun('x', { index: 1, total: 2 }, 'a'),
      shardRun('y', { index: 2, total: 2 }, 'a'),
    ]
    expect(() => mergeShards(root, dirs)).toThrow(/Tile a is in shard 1 and 2/)
  })

  it('refuses a run that is not a shard', () => {
    setup()
    const dirs = [shardRun('x', { index: 1, total: 1 }, 'a', { shard: undefined })]
    expect(() => mergeShards(root, dirs)).toThrow(/is not a shard/)
  })
})
