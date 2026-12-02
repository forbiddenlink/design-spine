import { createServer } from 'node:http'
import { type Browser, chromium } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import {
  installMotionObservers,
  judgeMotion,
  loadForMotion,
  scrollAndSample,
  summarizeMotion,
} from '../src/lib/motion.ts'

const tall = '<div style="height:4000px;background:linear-gradient(#fff,#ddd)"></div>'

const PAGES: Record<string, string> = {
  '/smooth': `<!doctype html><body style="margin:0">${tall}</body>`,
  // Blocks the main thread for 80ms on every scroll event and inserts a banner that pushes content down.
  '/janky': `<!doctype html><body style="margin:0"><p id="c">Content</p>${tall}<script>
    addEventListener('scroll', () => { const t = performance.now(); while (performance.now() - t < 80) {} })
    setTimeout(() => {
      const b = document.createElement('div'); b.style.height = '300px'; b.textContent = 'Late banner'
      document.body.prepend(b)
    }, 100)
    </script></body>`,
}

const server = createServer((req, res) => {
  res.setHeader('content-type', 'text/html')
  res.end(PAGES[req.url ?? ''] ?? 'missing')
})
let browser: Browser
let base = ''

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const addr = server.address()
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
  browser = await chromium.launch()
})

afterAll(async () => {
  await browser?.close()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

async function measure(path: string) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  await installMotionObservers(context)
  const page = await context.newPage()
  await loadForMotion(page, base + path)
  await page.waitForTimeout(300)
  const summary = summarizeMotion(await scrollAndSample(page))
  await context.close()
  return summary
}

it('passes a page that scrolls smoothly and holds still', async () => {
  const m = await measure('/smooth')
  expect(m.frames?.frames).toBeGreaterThan(10)
  expect(m.cls).toBe(0)
  expect(judgeMotion(m).map((i) => i.kind)).not.toContain('layout-shift')
  expect(m.worstLongFrameMs).toBeLessThan(200)
}, 30_000)

it('catches a scroll handler that blocks frames and a banner that shifts content', async () => {
  const m = await measure('/janky')
  expect(m.frames?.p95).toBeGreaterThan(60)
  expect(m.longFrames).toBeGreaterThan(0)
  expect(m.cls).toBeGreaterThan(0.1)
  expect(judgeMotion(m).map((i) => i.kind)).toEqual(
    expect.arrayContaining(['jank', 'layout-shift']),
  )
}, 30_000)
