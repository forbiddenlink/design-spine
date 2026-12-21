import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type Browser, chromium } from 'playwright'
import { PNG } from 'pngjs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'spine-browser-filter-'))
const servers: ChildProcess[] = []
let browser: Browser | undefined

function png(): Buffer {
  const image = new PNG({ width: 200, height: 300 })
  image.data.fill(255)
  return PNG.sync.write(image)
}

function tile(id: string, engine?: string) {
  const bytes = png()
  return {
    bytes,
    record: {
      id,
      file: `${id}.png`,
      route: '/',
      path: '/',
      state: 'ideal',
      viewport: 200,
      theme: 'light',
      ...(engine ? { browser: engine } : {}),
      status: 200,
      consoleErrors: [],
      pageErrors: [],
      brokenImages: [],
      overflowX: false,
      textClipped: [],
      blankRegions: { count: 0, boxes: [] },
      imageHash: createHash('sha256').update(bytes).digest('hex'),
    },
  }
}

/** Writes one run and starts a review server on it; resolves to its base URL. */
async function serve(name: string, tiles: ReturnType<typeof tile>[]): Promise<string> {
  const runDir = join(root, name, '.design-spine/runs/r')
  mkdirSync(runDir, { recursive: true })
  for (const t of tiles) writeFileSync(join(runDir, t.record.file), t.bytes)
  writeFileSync(
    join(runDir, 'run.json'),
    JSON.stringify({ id: 'r', baseUrl: 'http://example.test', tiles: tiles.map((t) => t.record) }),
  )
  const script = join(root, `${name}.ts`)
  writeFileSync(
    script,
    `import { startReviewServer } from ${JSON.stringify(resolve('src/lib/server.ts'))}; const server = startReviewServer(${JSON.stringify(runDir)}, 0); console.log('READY '+server.port);`,
  )
  const child = spawn('bun', [script], { stdio: ['ignore', 'pipe', 'pipe'] })
  servers.push(child)
  const port = await new Promise<string>((res, rej) => {
    const timer = setTimeout(() => rej(new Error('Review server did not start')), 10000)
    child.stdout?.on('data', (data) => {
      const match = String(data).match(/READY (\d+)/)
      if (match) {
        clearTimeout(timer)
        res(match[1] ?? '')
      }
    })
  })
  return `http://127.0.0.1:${port}`
}

let chromiumOnly = ''
let multi = ''

beforeAll(async () => {
  chromiumOnly = await serve('chromium-only', [tile('home__ideal__200__light')])
  multi = await serve('multi', [
    tile('home__ideal__200__light', 'chromium'),
    tile('home__ideal__200__light__firefox', 'firefox'),
    tile('home__ideal__200__light__webkit', 'webkit'),
  ])
  browser = await chromium.launch({ headless: true })
}, 30000)

afterAll(async () => {
  await browser?.close()
  for (const child of servers) child.kill()
  rmSync(root, { recursive: true, force: true })
})

const ids = (page: import('playwright').Page) =>
  page.locator('.tile').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-id')))

describe('review UI browser filter', () => {
  it('stays hidden for a Chromium-only run', async () => {
    const page = await (browser as Browser).newPage({ viewport: { width: 1260, height: 900 } })
    await page.goto(chromiumOnly)
    await page.locator('.tile').first().waitFor({ timeout: 60000 })
    await page.getByRole('button', { name: 'Filters' }).click()
    expect(await page.locator('#browser-field').isHidden()).toBe(true)
    await page.close()
  }, 90000)

  it('filters a multi-browser run by engine and keeps the choice in the URL', async () => {
    const page = await (browser as Browser).newPage({ viewport: { width: 1260, height: 900 } })
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(multi)
    await page.locator('.tile').first().waitFor({ timeout: 60000 })
    expect((await ids(page)).length).toBe(3)
    await page.getByRole('button', { name: 'Filters' }).click()
    const select = page.getByLabel('Browser')
    expect(await select.isVisible()).toBe(true)
    expect(await select.locator('option').allTextContents()).toEqual([
      'All browsers',
      'chromium',
      'firefox',
      'webkit',
    ])

    await select.selectOption('firefox')
    await expect.poll(() => ids(page)).toEqual(['home__ideal__200__light__firefox'])
    expect(new URL(page.url()).searchParams.get('browser')).toBe('firefox')

    // A reload or shared link reopens the same queue.
    await page.reload()
    await page.locator('.tile').first().waitFor({ timeout: 60000 })
    expect(await ids(page)).toEqual(['home__ideal__200__light__firefox'])

    // An engine the run does not hold falls back to all browsers.
    await page.goto(`${multi}/?browser=edge`)
    await page.locator('.tile').first().waitFor({ timeout: 60000 })
    expect((await ids(page)).length).toBe(3)
    expect(errors).toEqual([])
    await page.close()
  }, 120000)
})
