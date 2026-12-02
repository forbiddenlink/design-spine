import { createServer } from 'node:http'
import { type Browser, chromium } from 'playwright'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { measureUrl } from '../src/lib/refs.ts'

// A page with known design values, so the extractor's output can be checked exactly.
const PAGE = `<!doctype html><html><head><style>
  body { margin: 0; font: 16px/1.5 sans-serif; }
  .wrap { max-width: 1120px; margin: 0 auto; }
  section { padding: 96px 0; }
  h1 { font-size: 64px; margin: 0; }
  h2 { font-size: 36px; }
  .cta { display: inline-block; padding: 12px 20px; border-radius: 8px; background: #ff5a1f; color: #fff; }
  .ghost { border: 1px solid #ccc; border-radius: 8px; padding: 12px; }
  .pill { border-radius: 9999px; background: #eee; padding: 8px 16px; }
  small p { font-size: 13px; }
</style></head><body>
  <section><div class="wrap">
    <h1>Measure me</h1>
    <p>${'Body copy at sixteen pixels. '.repeat(20)}</p>
    <a class="cta" href="#">Start</a> <a class="ghost" href="#">Docs</a> <button class="pill">Pill</button>
  </div></section>
  <section style="padding: 80px 0"><div class="wrap"><h2>Later</h2><p>${'More copy. '.repeat(30)}</p></div></section>
  <section style="padding: 112px 0"><div class="wrap"><small><p>fine print</p></small></div></section>
</body></html>`

const server = createServer((_req, res) => {
  res.setHeader('content-type', 'text/html')
  res.end(PAGE)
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

it('reads heading, body, padding, container, radius and accent off a real page', async () => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const t = await measureUrl(page, `${base}/`)
  await page.close()
  expect(t).toEqual({
    headingPx: 64,
    bodyPx: 16,
    scale: 4,
    sectionPadPx: 96,
    containerPx: 1120,
    radiusPx: 8,
    accents: ['#ff5a1f'],
  })
}, 30_000)
