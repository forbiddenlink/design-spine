import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { runCapture } from '../src/lib/capture.ts'
import type { Manifest } from '../src/lib/types.ts'

// Needs `npx playwright install firefox webkit` besides chromium.
const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html')
  const label = (req.url ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
  res.end(
    `<html><style>body{background:#fff;color:#000}@media (prefers-color-scheme:dark){body{background:#000;color:#fff}}</style><body><h1>${label}</h1></body></html>`,
  )
})
let base = ''
const roots: string[] = []
const newRoot = (): string => {
  const root = mkdtempSync(join(tmpdir(), 'spine-browsers-e2e-'))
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
  viewports: [390],
  themes: { light: 'light', dark: 'dark', method: 'media' },
  capture: { ariaSnapshots: true },
  routes: [{ path: '/one', states: [{ name: 'ideal' }] }],
})

it('captures one route in chromium, firefox and webkit with browser-suffixed ids', async () => {
  const { run, dir } = await runCapture({
    root: newRoot(),
    baseUrl: base,
    concurrency: 3,
    manifest: manifest(),
    browsers: ['chromium', 'firefox', 'webkit'],
  })
  expect(run.tiles.map((t) => t.error).filter(Boolean)).toEqual([])
  expect(run.tiles.map((t) => t.id).sort()).toEqual([
    'one__ideal__390__dark',
    'one__ideal__390__dark__firefox',
    'one__ideal__390__dark__webkit',
    'one__ideal__390__light',
    'one__ideal__390__light__firefox',
    'one__ideal__390__light__webkit',
  ])
  for (const t of run.tiles) {
    expect(existsSync(join(dir, t.file)), t.file).toBe(true)
    expect(t.file).toBe(`${t.id}.png`)
    expect(t.imageHash).toBeTruthy()
  }
  expect(run.browsers).toEqual(['chromium', 'firefox', 'webkit'])
  expect(run.coverage?.every((c) => c.outcome === 'captured')).toBe(true)
  expect(Object.keys(run.provenance?.engines ?? {})).toEqual(['chromium', 'firefox', 'webkit'])
  // Dark must differ from light in each engine, so the theme applied there too.
  const warned = run.tiles.filter((t) => t.warnings?.some((w) => w.startsWith('Dark capture')))
  expect(warned.map((t) => t.browser)).toEqual([])
}, 120_000)

it('keeps a chromium-only run free of browser suffixes and engine versions', async () => {
  const { run } = await runCapture({
    root: newRoot(),
    baseUrl: base,
    concurrency: 2,
    manifest: manifest(),
  })
  expect(run.tiles.map((t) => t.id).sort()).toEqual([
    'one__ideal__390__dark',
    'one__ideal__390__light',
  ])
  expect(run.provenance).not.toHaveProperty('engines')
  expect(run.browsers).toEqual(['chromium'])
}, 60_000)

it('rejects an unknown --browser name before capturing', () => {
  const root = newRoot()
  writeFileSync(join(root, 'design-spine.json'), JSON.stringify(manifest()))
  const result = spawnSync('bun', [resolve('src/cli.ts'), 'capture', '--browser', 'safari'], {
    encoding: 'utf8',
    env: { ...process.env, SPINE_CWD: root },
    timeout: 60_000,
  })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toMatch(
    /--browser: unknown browser "safari". Use chromium, firefox, webkit./,
  )
})
