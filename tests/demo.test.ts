import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEMO_SITE_DIR, demoManifest, startDemoSite } from '../src/lib/demo.ts'
import { validateManifest } from '../src/lib/manifest.ts'

describe('demoManifest', () => {
  it('is a valid manifest for the three demo pages', () => {
    const m = validateManifest(demoManifest('http://127.0.0.1:5555'))
    expect(m.baseUrl).toBe('http://127.0.0.1:5555')
    expect(m.routes.map((r) => r.path)).toEqual(['/', '/pricing', '/about'])
    expect(m.viewports).toEqual([390, 1280])
  })
})

describe('startDemoSite', () => {
  it('serves each page and 404s everything else', async () => {
    const site = await startDemoSite()
    try {
      for (const path of ['/', '/pricing', '/about']) {
        const res = await fetch(site.url + path)
        expect(res.status).toBe(200)
        expect(res.headers.get('content-type')).toContain('text/html')
      }
      for (const path of ['/missing', '/index.html', '/..%2f..%2fpackage.json', '/v1.css'])
        expect((await fetch(site.url + path)).status).toBe(404)
      expect((await fetch(site.url, { method: 'POST' })).status).toBe(404)
    } finally {
      await site.close()
    }
  })

  it('switches the stylesheet between variants', async () => {
    const site = await startDemoSite()
    try {
      const v1 = await (await fetch(`${site.url}/style.css`)).text()
      site.setVariant('v2')
      const v2 = await (await fetch(`${site.url}/style.css`)).text()
      expect(v2).not.toBe(v1)
      expect(v2).toContain('--brand: #d1495b')
    } finally {
      await site.close()
    }
  })

  it('picks a free port per call and releases it on close', async () => {
    const a = await startDemoSite()
    const b = await startDemoSite()
    expect(a.port).not.toBe(b.port)
    await a.close()
    await b.close()
    await expect(fetch(a.url)).rejects.toThrow()
  })
})

describe('demo site files', () => {
  const files = readdirSync(DEMO_SITE_DIR)
  it('stay small and need no network', () => {
    const total = files.reduce((n, f) => n + statSync(join(DEMO_SITE_DIR, f)).size, 0)
    expect(total).toBeLessThan(50_000)
    for (const f of files) {
      const text = readFileSync(join(DEMO_SITE_DIR, f), 'utf8')
      expect(text, f).not.toMatch(/https?:\/\/|@import|<script|url\(/)
    }
  })
})

describe('published package', () => {
  it('includes the demo site', () => {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    const packed = (JSON.parse(out)[0].files as { path: string }[]).map((f) => f.path)
    for (const f of files()) expect(packed, f).toContain(`src/demo/site/${f}`)
    expect(packed).toContain('src/commands/demo.ts')
  })
})

function files(): string[] {
  return readdirSync(DEMO_SITE_DIR)
}
