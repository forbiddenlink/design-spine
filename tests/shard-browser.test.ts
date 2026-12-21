import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runCapture } from '../src/lib/capture.ts'
import { loadRun, resolveRunDir } from '../src/lib/runs.ts'
import type { Manifest } from '../src/lib/types.ts'

const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html')
  const label = (req.url ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  res.end(`<html><body><h1>${label}</h1></body></html>`)
})
let base = ''
const roots: string[] = []
const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'spine-shard-e2e-'))
  roots.push(root)
  return root
}
beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No address')
  base = `http://127.0.0.1:${address.port}`
})
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const root of roots) rmSync(root, { recursive: true, force: true })
})

const manifest = (): Manifest => ({
  baseUrl: base,
  viewports: [390, 800],
  themes: { light: 'light', dark: 'dark', method: 'media' },
  capture: { ariaSnapshots: true },
  routes: [
    { path: '/one', states: [{ name: 'ideal' }] },
    { path: '/two', states: [{ name: 'ideal' }] },
  ],
})

it('merged shards equal an unsharded capture and work with diff', async () => {
  const whole = await runCapture({
    root: newRoot(),
    baseUrl: base,
    concurrency: 2,
    manifest: manifest(),
  })
  const root = newRoot()
  const shard1 = await runCapture({
    root,
    baseUrl: base,
    concurrency: 2,
    manifest: manifest(),
    shard: { index: 1, total: 2 },
  })
  const shard2 = await runCapture({
    root,
    baseUrl: base,
    concurrency: 2,
    manifest: manifest(),
    shard: { index: 2, total: 2 },
  })
  // Each shard captures half of the four groups, both themes together.
  expect(shard1.run.tiles).toHaveLength(4)
  expect(shard2.run.tiles).toHaveLength(4)
  expect(shard1.run.coverage?.filter((c) => c.outcome === 'filtered')).toHaveLength(4)
  expect(shard1.run.shard).toEqual({ index: 1, total: 2 })

  const cliRun = (...args: string[]) =>
    spawnSync('bun', [resolve('src/cli.ts'), ...args], {
      encoding: 'utf8',
      env: { ...process.env, SPINE_CWD: root },
      timeout: 60_000,
    })
  const mergeResult = cliRun('merge', shard2.dir, shard1.dir)
  expect(mergeResult.status, mergeResult.stderr).toBe(0)
  const mergedDir = resolveRunDir(root, 'latest')
  const merged = { dir: mergedDir, run: loadRun(mergedDir) }
  expect(merged.run.tiles.map((t) => t.id)).toEqual(whole.run.tiles.map((t) => t.id))
  expect(merged.run.tiles.map((t) => t.imageHash)).toEqual(whole.run.tiles.map((t) => t.imageHash))
  expect(merged.run.coverage).toEqual(whole.run.coverage)
  expect(merged.run.shard).toBeUndefined()
  const saved = JSON.parse(readFileSync(join(merged.dir, 'run.json'), 'utf8'))
  expect(saved.tiles).toHaveLength(8)
  for (const t of merged.run.tiles) {
    expect(existsSync(join(merged.dir, t.file))).toBe(true)
    expect(existsSync(join(merged.dir, t.file.replace(/\.png$/, '.aria.yml')))).toBe(true)
  }

  // The CLI runs under Bun, which diff's image loop needs for more than a few tiles.
  const diff = cliRun('diff', '--json', '--allow-new')
  expect(diff.status, diff.stderr).toBe(0)
  const rows = JSON.parse(diff.stdout).rows as { result: string }[]
  expect(rows).toHaveLength(8)
  expect(rows.every((r) => r.result === 'new')).toBe(true)
}, 120000)
