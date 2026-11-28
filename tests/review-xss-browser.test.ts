import { type ChildProcess, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type Browser, chromium } from 'playwright'
import { PNG } from 'pngjs'
import { expect, it } from 'vitest'

const PAYLOAD = '<img src=x onerror="window.__xss=1">'

it('treats tampered comparison URLs and markup in tile names as inert text', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spine-review-xss-'))
  let child: ChildProcess | undefined
  let browser: Browser | undefined
  try {
    const runRoot = join(root, '.design-spine/runs')
    const baselines = join(root, '.design-spine/baselines')
    mkdirSync(baselines, { recursive: true })
    const png = new PNG({ width: 40, height: 40 })
    png.data.fill(255)
    const bytes = PNG.sync.write(png)
    writeFileSync(join(baselines, 'tile.png'), bytes)
    const tile = {
      id: 'tile',
      file: 'tile.png',
      route: PAYLOAD,
      path: '/',
      state: PAYLOAD,
      viewport: 390,
      theme: 'light',
      status: 200,
      consoleErrors: [],
      pageErrors: [],
      brokenImages: [],
      overflowX: false,
      textClipped: [],
      blankRegions: { count: 0, boxes: [] },
      imageHash: createHash('sha256').update(bytes).digest('hex'),
    }
    const dir = join(runRoot, 'a')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tile.png'), bytes)
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({
        id: 'a',
        baseUrl: 'http://example.test',
        tiles: [tile],
        coverage: [{ ...tile, outcome: 'captured' }],
      }),
    )
    const script = join(root, 'server.ts')
    writeFileSync(
      script,
      `import { startReviewServer } from ${JSON.stringify(resolve('src/lib/server.ts'))}; const server = startReviewServer(${JSON.stringify(dir)}, 0); console.log('READY '+server.port);`,
    )
    child = spawn('bun', [script], { stdio: ['ignore', 'pipe', 'pipe'] })
    const port = await new Promise<string>((res, rej) => {
      const timer = setTimeout(() => rej(new Error('Review server did not start')), 10000)
      child?.stdout?.on('data', (data) => {
        const match = String(data).match(/READY (\d+)/)
        if (match) {
          clearTimeout(timer)
          res(match[1] ?? '')
        }
      })
      child?.on('exit', () => {
        clearTimeout(timer)
        rej(new Error('Review server exited'))
      })
    })
    browser = await chromium.launch({ headless: true })
    const page = await (await browser.newContext()).newPage()
    page.setDefaultTimeout(8000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const evil = ['javascript:window.__xss=1', '//evil.test/x.png', 'data:image/svg+xml,<svg/>']
    for (const bad of evil) {
      await page.route('**/api/comparison*', async (route) => {
        const response = await route.fetch()
        const body = await response.json()
        const entries = body.tiles ?? body
        for (const entry of Object.values(entries) as Record<string, unknown>[]) {
          entry.status = 'changed'
          entry.baselineUrl = bad
          entry.diffUrl = bad
        }
        await route.fulfill({ response, json: body })
      })
      await page.goto(`http://127.0.0.1:${port}`)
      await page.getByText('Comparison ready', { exact: false }).waitFor()
      await page.locator('.thumb').first().click()
      await page.locator('#lightbox[open]').waitFor()
      for (const mode of ['Baseline', 'Onion skin', 'Side by side', 'Difference']) {
        await page
          .getByRole('radio', { name: mode })
          .evaluate((radio: HTMLInputElement) => {
            radio.disabled = false
            radio.click()
          })
          .catch(() => {})
      }
      const sources = await page.evaluate(() =>
        [...document.querySelectorAll('img')].map((img) => img.getAttribute('src') ?? ''),
      )
      for (const src of sources) {
        expect(src).not.toContain('evil.test')
        // Only plain same-origin paths (or an empty src) may ever be present.
        expect(src === '' || /^\/[\w.~%/-]+(\?[\w.~%=&-]*)?$/.test(src)).toBe(true)
      }
      expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined()
      await page.unroute('**/api/comparison*')
    }
    // Markup in route/state names stays text: no element was created from it.
    expect(await page.locator('img[src="x"]').count()).toBe(0)
    expect(await page.evaluate(() => (window as { __xss?: number }).__xss)).toBeUndefined()
    expect(errors).toEqual([])
  } finally {
    await browser?.close()
    child?.kill()
    rmSync(root, { recursive: true, force: true })
  }
}, 60000)
