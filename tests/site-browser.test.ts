import { existsSync, readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { chromium } from 'playwright'
import { expect, it } from 'vitest'
import { siteFixture } from './helpers/site-fixture.ts'

it('lets visitors inspect, compare, reject and reset an example without writing a review', async () => {
  const fixture = await siteFixture()
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1260, height: 800 } })
    const page = await context.newPage()
    const writes: string[] = []
    const external: string[] = []
    page.on('request', (request) => {
      if (request.method() !== 'GET') writes.push(request.url())
      const url = new URL(request.url())
      if (!['127.0.0.1', 'localhost'].includes(url.hostname) && url.protocol !== 'data:')
        external.push(request.url())
    })
    await page.goto(fixture.url)
    const demo = page.getByRole('region', { name: 'Try a review' })
    await demo.waitFor({ timeout: 2000 })
    // The working review frame sits in the first viewport; the real contact sheet follows it.
    const demoBox = await demo.boundingBox()
    expect(demoBox?.y).toBeLessThan(560)
    expect((await page.locator('.sheet').first().boundingBox())?.y).toBeGreaterThan(demoBox?.y ?? 0)
    await demo.getByRole('button', { name: 'Baseline', exact: true }).click()
    expect(await demo.locator('.demo-obstruction').isVisible()).toBe(false)
    await demo.getByRole('button', { name: 'Difference', exact: true }).click()
    expect(await demo.locator('.demo-obstruction').isVisible()).toBe(true)
    expect(await demo.getByText('Banner covers the action.', { exact: true }).isVisible()).toBe(
      true,
    )
    await demo.getByLabel('Review note').fill('Keep the action visible on mobile.')
    await demo.getByRole('button', { name: 'Reject example' }).click()
    expect(await demo.getByRole('status').textContent()).toContain(
      'Keep the action visible on mobile.',
    )
    await demo.getByRole('button', { name: 'Reset example' }).click()
    expect(await demo.getByLabel('Review note').inputValue()).toBe('')
    expect(await demo.getByRole('status').textContent()).toContain('Pending')
    await page.setViewportSize({ width: 390, height: 800 })
    // Every link and button a visitor taps is at least 24px tall (WCAG 2.5.8).
    const small = await page.evaluate(() =>
      [...document.querySelectorAll('a[href], button, summary')]
        .filter((el) => {
          const r = el.getBoundingClientRect()
          return (
            r.width > 0 &&
            r.height > 0 &&
            r.height < 24 &&
            getComputedStyle(el).display !== 'inline'
          )
        })
        .map((el) => `${el.tagName}.${el.className}:${el.textContent?.trim().slice(0, 20)}`),
    )
    expect(small).toEqual([])
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    const comparison = page.locator('.table-scroll')
    await comparison.focus()
    expect(await comparison.evaluate((table) => document.activeElement === table)).toBe(true)
    await page.keyboard.press('ArrowRight')
    await page.waitForFunction(() => (document.querySelector('.table-scroll')?.scrollLeft ?? 0) > 0)
    const accessibility = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze()
    expect(
      accessibility.violations.map((issue) => ({
        id: issue.id,
        targets: issue.nodes.map((node) => node.target),
      })),
    ).toEqual([])
    expect(writes).toEqual([])
    // The site promises nothing leaves your machine; it should not call out either.
    expect(external).toEqual([])
    expect(await page.evaluate(() => document.fonts.check('16px Sora'))).toBe(true)
  } finally {
    await browser.close()
    await fixture.close()
  }
}, 30000)

it('hosts its share image and a branded 404 on the site itself', () => {
  const html = readFileSync('site/index.html', 'utf8')
  const og = html.match(/property="og:image" content="([^"]+)"/)?.[1] ?? ''
  expect(og).toBe('https://design-spine.vercel.app/og.png')
  expect(existsSync('site/og.png')).toBe(true)
  const notFound = readFileSync('site/404.html', 'utf8')
  expect(notFound).toContain('<title>')
  expect(notFound).toContain('href="/"')
  expect(notFound).not.toMatch(/\u2014/)
})
