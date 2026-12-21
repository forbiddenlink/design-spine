import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, describe, expect, it } from 'vitest'
import type { HandoffBrief, ReviewFile, RunRecord, Tile } from '../src/lib/types.ts'
import { createSpineMcpServer } from '../src/mcp.ts'

const HASH = 'a'.repeat(64)

const tile = (id: string, over: Partial<Tile> = {}): Tile => ({
  id,
  file: `${id}.png`,
  route: '/dash',
  path: '/dash',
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

/** Fixture project: four tiles, one approved, one rejected, two pending. */
function project(): { root: string; runDir: string } {
  const root = mkdtempSync(join(tmpdir(), 'spine-mcp-'))
  const runDir = join(root, '.design-spine/runs/run-1')
  mkdirSync(runDir, { recursive: true })
  const run: RunRecord = {
    id: 'run-1',
    startedAt: '2026-11-01T10:00:00Z',
    finishedAt: '2026-11-01T10:01:00Z',
    baseUrl: 'http://localhost:3000',
    tiles: [
      tile('a', { imageHash: HASH }),
      tile('b', { state: 'empty', theme: 'dark', consoleErrors: ['boom'] }),
      tile('c', { route: '/settings', path: '/settings', viewport: 390 }),
      tile('d', { route: '/settings', path: '/settings', state: 'empty' }),
    ],
  }
  writeFileSync(join(runDir, 'run.json'), JSON.stringify(run))
  for (const t of run.tiles) writeFileSync(join(runDir, t.file), '')
  mkdirSync(join(runDir, 'diff'))
  writeFileSync(join(runDir, 'diff/b.png'), '')
  const review: ReviewFile = {
    tiles: {
      a: { decision: 'approve', note: '', updatedAt: '2026-11-01T11:00:00Z' },
      b: {
        decision: 'reject',
        note: 'clipped',
        updatedAt: '2026-11-01T11:00:00Z',
        anchor: { x: 10, y: 20, imageHash: HASH },
      },
      c: { decision: null, note: 'maybe', updatedAt: '2026-11-01T11:00:00Z' },
    },
  }
  writeFileSync(join(runDir, 'review.json'), JSON.stringify(review))
  return { root, runDir }
}

/** path -> "mtimeMs:content" for every file under dir. */
function snapshot(dir: string, out: Record<string, string> = {}): Record<string, string> {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) snapshot(p, out)
    else out[p] = `${statSync(p).mtimeMs}:${readFileSync(p, 'utf8')}`
  }
  return out
}

const open: Client[] = []
async function connect(root: string): Promise<Client> {
  const server = createSpineMcpServer(root)
  const client = new Client({ name: 'test', version: '0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await Promise.all([server.connect(a), client.connect(b)])
  open.push(client)
  return client
}
afterEach(async () => {
  await Promise.all(open.splice(0).map((c) => c.close()))
})

const json = <T = Record<string, unknown>>(r: unknown): T => {
  const content = (r as { content: { type: string; text: string }[] }).content
  return JSON.parse(content[0]?.text ?? 'null')
}

describe('spine mcp tool list', () => {
  it('exposes exactly the four read-only tools', async () => {
    const client = await connect(project().root)
    const { tools } = await client.listTools()
    expect(tools.map((t) => t.name).sort()).toEqual([
      'spine_changed_tiles',
      'spine_list_tiles',
      'spine_rejections',
      'spine_status',
    ])
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true)
  })
})

describe('spine_status', () => {
  it('summarises the latest run from files already on disk', async () => {
    const { root, runDir } = project()
    const client = await connect(root)
    const s = json(await client.callTool({ name: 'spine_status', arguments: {} }))
    expect(s).toMatchObject({
      runId: 'run-1',
      startedAt: '2026-11-01T10:00:00Z',
      finishedAt: '2026-11-01T10:01:00Z',
      tiles: 4,
      approved: 1,
      rejected: 1,
      pending: 2,
      flagged: 1,
      runDir,
    })
    expect(s.reviewCommand).toContain('spine review --run run-1')
  })

  it('treats a missing review.json as all pending', async () => {
    const { root, runDir } = project()
    const { rmSync } = await import('node:fs')
    rmSync(join(runDir, 'review.json'))
    const client = await connect(root)
    const s = json(await client.callTool({ name: 'spine_status', arguments: {} }))
    expect(s).toMatchObject({ approved: 0, rejected: 0, pending: 4 })
  })

  it('reports a tool error when there is no run yet', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'spine-mcp-empty-'))
    const client = await connect(empty)
    const r = await client.callTool({ name: 'spine_status', arguments: {} })
    expect(r.isError).toBe(true)
  })
})

describe('spine_list_tiles', () => {
  it('lists every tile with route, state, viewport, image path, hash and status', async () => {
    const { root, runDir } = project()
    const client = await connect(root)
    const rows = json<Record<string, unknown>[]>(
      await client.callTool({ name: 'spine_list_tiles', arguments: {} }),
    )
    expect(rows).toHaveLength(4)
    expect(rows[0]).toEqual({
      id: 'a',
      route: '/dash',
      state: 'ideal',
      viewport: 1280,
      theme: 'light',
      imagePath: join(runDir, 'a.png'),
      imageHash: HASH,
      status: 'approved',
      note: '',
      anchor: null,
    })
    expect(rows[1]).toMatchObject({
      id: 'b',
      status: 'rejected',
      imageHash: null,
      note: 'clipped',
      anchor: { x: 10, y: 20, stale: true },
    })
    expect(rows[2]).toMatchObject({ id: 'c', status: 'pending' })
    expect(rows[3]).toMatchObject({ id: 'd', status: 'pending' })
  })

  it.each([
    ['approved', ['a']],
    ['rejected', ['b']],
    ['pending', ['c', 'd']],
  ])('filters by status %s', async (status, ids) => {
    const client = await connect(project().root)
    const rows = json<{ id: string }[]>(
      await client.callTool({ name: 'spine_list_tiles', arguments: { status } }),
    )
    expect(rows.map((r) => r.id)).toEqual(ids)
  })

  it('rejects an unknown status filter', async () => {
    const client = await connect(project().root)
    const r = await client.callTool({ name: 'spine_list_tiles', arguments: { status: 'bogus' } })
    expect(r.isError).toBe(true)
  })
})

describe('spine_rejections', () => {
  it('returns the handoff brief for rejected tiles, with the stale anchor flagged', async () => {
    const { root, runDir } = project()
    const client = await connect(root)
    const brief = json<HandoffBrief>(
      await client.callTool({ name: 'spine_rejections', arguments: {} }),
    )
    expect(brief.runId).toBe('run-1')
    expect(brief.tiles.map((t) => t.id)).toEqual(['b'])
    expect(brief.tiles[0]).toMatchObject({
      route: '/dash',
      state: 'empty',
      theme: 'dark',
      decision: 'reject',
      note: 'clipped',
      screenshot: join(runDir, 'b.png'),
      anchor: { x: 10, y: 20, stale: true },
      findings: ['1 console error'],
    })
  })

  it('adds flagged pending tiles with includeFlagged', async () => {
    const client = await connect(project().root)
    const brief = json<HandoffBrief>(
      await client.callTool({ name: 'spine_rejections', arguments: { includeFlagged: true } }),
    )
    expect(brief.tiles.map((t) => t.id)).toEqual(['b'])
    expect(brief.includeFlagged).toBe(true)
  })

  it('rejects a non-boolean includeFlagged', async () => {
    const client = await connect(project().root)
    const r = await client.callTool({
      name: 'spine_rejections',
      arguments: { includeFlagged: 'yes' },
    })
    expect(r.isError).toBe(true)
  })
})

describe('read-only guarantee', () => {
  it('leaves every file under .design-spine byte- and mtime-identical after all calls', async () => {
    const { root } = project()
    const before = snapshot(join(root, '.design-spine'))
    const client = await connect(root)
    await client.callTool({ name: 'spine_status', arguments: {} })
    await client.callTool({ name: 'spine_list_tiles', arguments: {} })
    for (const status of ['approved', 'rejected', 'pending'])
      await client.callTool({ name: 'spine_list_tiles', arguments: { status } })
    expect(snapshot(join(root, '.design-spine'))).toEqual(before)
  })

  it('does not create review.json when none exists', async () => {
    const { root, runDir } = project()
    const { rmSync, existsSync } = await import('node:fs')
    rmSync(join(runDir, 'review.json'))
    const client = await connect(root)
    await client.callTool({ name: 'spine_status', arguments: {} })
    await client.callTool({ name: 'spine_list_tiles', arguments: {} })
    expect(existsSync(join(runDir, 'review.json'))).toBe(false)
  })
})

describe('spine_changed_tiles', () => {
  const rows = [
    { id: 'a', result: 'ok', ratio: '0.00000' },
    {
      id: 'b',
      result: 'CHANGED',
      ratio: '0.04000',
      diffImage: '/x/diff/b.png',
      box: { x: 1, y: 2, w: 3, h: 4 },
    },
    { id: 'c', result: 'new', ratio: '-' },
    { id: 'd', result: 'no-capture', ratio: '-' },
  ]

  it('returns changed, new and failed tiles from diff.json with box and reason', async () => {
    const { root, runDir } = project()
    writeFileSync(join(runDir, 'diff.json'), JSON.stringify({ policy: 'pixels', rows }))
    const client = await connect(root)
    const out = json<{ runId: string; tiles: Record<string, unknown>[] }>(
      await client.callTool({ name: 'spine_changed_tiles', arguments: {} }),
    )
    expect(out.runId).toBe('run-1')
    expect(out.tiles.map((t) => t.id)).toEqual(['b', 'c', 'd'])
    expect(out.tiles[0]).toMatchObject({
      result: 'CHANGED',
      ratio: '0.04000',
      box: { x: 1, y: 2, w: 3, h: 4 },
      diffImage: join(runDir, 'diff/b.png'),
    })
    expect(String(out.tiles[0]?.reason)).toMatch(/pixels/i)
  })

  it('tells the agent to run spine diff when there is no diff.json', async () => {
    const client = await connect(project().root)
    const r = await client.callTool({ name: 'spine_changed_tiles', arguments: {} })
    expect(r.isError).toBe(true)
    expect(JSON.stringify(r.content)).toContain('spine diff')
  })

  it('writes nothing', async () => {
    const { root, runDir } = project()
    writeFileSync(join(runDir, 'diff.json'), JSON.stringify({ rows }))
    const before = snapshot(root)
    const client = await connect(root)
    await client.callTool({ name: 'spine_changed_tiles', arguments: {} })
    expect(snapshot(root)).toEqual(before)
  })
})

describe('untrusted run data', () => {
  it('refuses a run path outside .design-spine/runs', async () => {
    const { root } = project()
    const client = await connect(root)
    for (const run of ['/tmp', '../run-1', 'run-1/../../x']) {
      const r = await client.callTool({ name: 'spine_changed_tiles', arguments: { run } })
      expect(r.isError).toBe(true)
      expect(JSON.stringify(r.content)).toContain('run id')
    }
  })

  it('accepts a run id', async () => {
    const { root, runDir } = project()
    writeFileSync(join(runDir, 'diff.json'), JSON.stringify({ rows: [] }))
    const client = await connect(root)
    const out = json<{ runId: string }>(
      await client.callTool({ name: 'spine_changed_tiles', arguments: { run: 'run-1' } }),
    )
    expect(out.runId).toBe('run-1')
  })

  it('returns null for a screenshot that is missing or links outside the run', async () => {
    const { root, runDir } = project()
    const outside = mkdtempSync(join(tmpdir(), 'spine-mcp-outside-'))
    writeFileSync(join(outside, 'secret.png'), '')
    rmSync(join(runDir, 'a.png'))
    rmSync(join(runDir, 'c.png'))
    symlinkSync(join(outside, 'secret.png'), join(runDir, 'c.png'))
    const client = await connect(root)
    const rows = json<{ id: string; imagePath: string | null }[]>(
      await client.callTool({ name: 'spine_list_tiles', arguments: {} }),
    )
    expect(rows.find((r) => r.id === 'a')?.imagePath).toBeNull()
    expect(rows.find((r) => r.id === 'c')?.imagePath).toBeNull()
    expect(rows.find((r) => r.id === 'b')?.imagePath).toBe(join(runDir, 'b.png'))
  })

  it('returns null for a diff image path diff.json points elsewhere', async () => {
    const { root, runDir } = project()
    const rows = [{ id: 'b', result: 'CHANGED', ratio: '0.1', diffImage: '/etc/passwd' }]
    writeFileSync(join(runDir, 'diff.json'), JSON.stringify({ rows }))
    const client = await connect(root)
    const out = json<{ tiles: { diffImage: string | null }[] }>(
      await client.callTool({ name: 'spine_changed_tiles', arguments: {} }),
    )
    expect(out.tiles[0]?.diffImage).toBeNull()
  })

  it('caps page-controlled finding text', async () => {
    const { root, runDir } = project()
    const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as RunRecord
    const b = run.tiles[1] as Tile
    b.redirectedTo = `/${'x'.repeat(5000)}`
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(run))
    const client = await connect(root)
    const brief = json<HandoffBrief>(
      await client.callTool({ name: 'spine_rejections', arguments: {} }),
    )
    for (const f of brief.tiles[0]?.findings ?? []) expect(f.length).toBeLessThanOrEqual(301)
  })

  it('caps route, state and note in spine_list_tiles', async () => {
    const { root, runDir } = project()
    const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as RunRecord
    ;(run.tiles[0] as Tile).route = `/${'r'.repeat(5000)}`
    ;(run.tiles[0] as Tile).state = 's'.repeat(5000)
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(run))
    const review = JSON.parse(readFileSync(join(runDir, 'review.json'), 'utf8')) as ReviewFile
    ;(review.tiles.a as { note: string }).note = 'n'.repeat(5000)
    writeFileSync(join(runDir, 'review.json'), JSON.stringify(review))
    const client = await connect(root)
    const rows = json<{ id: string; route: string; state: string; note: string }[]>(
      await client.callTool({ name: 'spine_list_tiles', arguments: {} }),
    )
    const a = rows.find((r) => r.id === 'a')
    for (const s of [a?.route, a?.state, a?.note]) expect(s?.length).toBeLessThanOrEqual(301)
  })

  it('refuses a run.json with a null tile', async () => {
    const { root, runDir } = project()
    const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'))
    run.tiles.push(null)
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(run))
    const client = await connect(root)
    const r = await client.callTool({ name: 'spine_status', arguments: {} })
    expect(r.isError).toBe(true)
    expect(JSON.stringify(r.content)).toContain('Invalid tile')
  })

  it('refuses a run.json whose tile id could name a path', async () => {
    const { root, runDir } = project()
    const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) as RunRecord
    ;(run.tiles[0] as Tile).id = '../../out/x'
    writeFileSync(join(runDir, 'run.json'), JSON.stringify(run))
    const client = await connect(root)
    const r = await client.callTool({ name: 'spine_status', arguments: {} })
    expect(r.isError).toBe(true)
    expect(JSON.stringify(r.content)).toContain('Invalid tile')
  })
})
