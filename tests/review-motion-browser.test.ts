import { type ChildProcess, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { type Browser, chromium } from 'playwright'
import { expect, it } from 'vitest'

it('shows the motion report beside the captures, with each page clip playable', async () => {
  const root = mkdtempSync(join(tmpdir(), 'spine-review-motion-'))
  let child: ChildProcess | undefined
  let browser: Browser | undefined
  try {
    const run = join(root, '.design-spine/runs/r1')
    mkdirSync(run, { recursive: true })
    writeFileSync(
      join(run, 'run.json'),
      JSON.stringify({
        id: 'r1',
        startedAt: '',
        finishedAt: '',
        baseUrl: 'http://localhost',
        tiles: [
          {
            id: 't',
            file: 't.png',
            route: '/',
            path: '/',
            state: 'default',
            viewport: 390,
            theme: 'light',
            status: 200,
            consoleErrors: [],
            pageErrors: [],
            brokenImages: [],
            overflowX: false,
            textClipped: [],
            blankRegions: { count: 0, boxes: [] },
          },
        ],
      }),
    )
    const motion = join(root, '.design-spine/motion')
    mkdirSync(motion, { recursive: true })
    writeFileSync(join(motion, 'home.webm'), 'clip')
    const frames = { frames: 60, p50: 16.7, p95: 50, p99: 60, worst: 70, dropped: 4 }
    writeFileSync(
      join(motion, 'motion.json'),
      JSON.stringify({
        measuredAt: '2026-12-02T10:00:00Z',
        runs: 3,
        pages: [
          {
            route: '/',
            summary: {
              frames,
              longFrames: 2,
              blockingMs: 80,
              worstLongFrameMs: 250,
              worstLongFrame: { phase: 'scrolling', scriptMs: 150 },
              cls: 0.02,
              runs: 3,
              maxLongFrameMs: 300,
            },
            issues: [{ kind: 'jank', detail: 'p95 frame 50.0ms' }],
            video: join(motion, 'home.webm'),
          },
          { route: '/about', issues: [], error: 'timeout' },
        ],
      }),
    )
    const script = join(root, 'serve.ts')
    writeFileSync(
      script,
      `import { startReviewServer } from ${JSON.stringify(resolve('src/lib/server.ts'))}; const s = startReviewServer(${JSON.stringify(run)}, 0); console.log('READY '+s.port);`,
    )
    child = spawn('bun', [script], { stdio: ['ignore', 'pipe', 'pipe'] })
    const port = await new Promise<string>((res, rej) => {
      const timer = setTimeout(() => rej(new Error('Review server did not start')), 10000)
      child?.stdout?.on('data', (d) => {
        const m = String(d).match(/READY (\d+)/)
        if (m) {
          clearTimeout(timer)
          res(m[1] ?? '')
        }
      })
    })
    browser = await chromium.launch()
    const page = await browser.newPage()
    await page.goto(`http://127.0.0.1:${port}/`)
    const panel = page.locator('#motion')
    await expect.poll(() => panel.isVisible()).toBe(true)
    await expect
      .poll(() => page.locator('#motion-summary').textContent())
      .toBe('Motion · 1 issue on 2 pages · median of 3 runs')
    await panel.locator('summary').click()
    const rows = panel.locator('.motion-page')
    expect(await rows.count()).toBe(2)
    const first = (await rows.nth(0).textContent()) ?? ''
    expect(first).toContain('p95 frame 50.0ms')
    expect(first).toContain('longest freeze 250ms (scrolling, 150ms script)')
    expect(first).toContain('one run froze for 300ms')
    expect(await rows.nth(0).locator('video').getAttribute('src')).toBe('/motion/home.webm?run=r1')
    expect(await rows.nth(1).textContent()).toContain('not measured: timeout')
    expect(await rows.nth(1).locator('video').count()).toBe(0)
  } finally {
    await browser?.close()
    child?.kill()
    rmSync(root, { recursive: true, force: true })
  }
}, 30000)
