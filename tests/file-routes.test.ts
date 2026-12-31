import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { detectFileRouter, scanFileRoutes } from '../src/lib/file-routes.ts'

const roots: string[] = []
function project(deps: Record<string, string>, files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), 'spine-file-routes-'))
  roots.push(root)
  writeFileSync(join(root, 'package.json'), JSON.stringify({ dependencies: deps }))
  for (const f of files) {
    mkdirSync(join(root, f, '..'), { recursive: true })
    writeFileSync(join(root, f), '')
  }
  return root
}
afterAll(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true })
})

const scan = (root: string) => {
  const detected = detectFileRouter(root)
  if (!detected) throw new Error('no router detected')
  return { router: detected.router, ...scanFileRoutes(detected) }
}

describe('detectFileRouter', () => {
  it('needs the framework dependency, not just a folder name', () => {
    expect(detectFileRouter(project({}, ['pages/index.tsx']))).toBeNull()
    expect(detectFileRouter(project({ next: '16' }, ['src/pages/index.tsx']))?.router).toBe(
      'next-pages',
    )
  })
  it('returns null when the framework has no routes folder', () => {
    expect(detectFileRouter(project({ astro: '6' }, ['src/main.ts']))).toBeNull()
  })
})

describe('scanFileRoutes', () => {
  it('reads the Next.js pages router without special files, API routes or tests', () => {
    const result = scan(
      project({ next: '16' }, [
        'pages/index.tsx',
        'pages/about.tsx',
        'pages/blog/index.tsx',
        'pages/blog/[slug].tsx',
        'pages/docs/[[...path]].tsx',
        'pages/_app.tsx',
        'pages/_document.tsx',
        'pages/404.tsx',
        'pages/500.tsx',
        'pages/api/health.ts',
        'pages/about.test.tsx',
        'pages/types.d.ts',
      ]),
    )
    expect(result.static).toEqual(['/', '/about', '/blog', '/docs'])
    expect(result.dynamic).toEqual(['/docs/[[...path]]', '/blog/[slug]'].sort())
    expect(result.notFound).toBe(true)
  })
  it('reads SvelteKit +page files, drops groups and matchers, and scopes +error boundaries', () => {
    const result = scan(
      project({ '@sveltejs/kit': '3' }, [
        'src/routes/+page.svelte',
        'src/routes/+error.svelte',
        'src/routes/(app)/settings/+page.svelte',
        'src/routes/shop/+error.svelte',
        'src/routes/shop/[id=integer]/+page.svelte',
        'src/routes/lang/[[locale]]/+page.svelte',
        'src/routes/api/+server.ts',
      ]),
    )
    expect(result.static).toEqual(['/', '/lang', '/settings'])
    expect(result.dynamic).toEqual(['/lang/[[locale]]', '/shop/[id]'])
    expect(result.special?.['/']?.error).toBe(true)
    expect(result.special?.['/settings']?.error).toBe(false)
    expect(result.special?.['/shop/[id]']?.error).toBe(true)
  })
  it('reads Astro pages and skips endpoints and private files', () => {
    const result = scan(
      project({ astro: '6' }, [
        'src/pages/index.astro',
        'src/pages/about.md',
        'src/pages/blog/[...slug].astro',
        'src/pages/rss.xml.ts',
        'src/pages/_draft.astro',
        'src/pages/404.astro',
      ]),
    )
    expect(result.static).toEqual(['/', '/about'])
    expect(result.dynamic).toEqual(['/blog/[...slug]'])
    expect(result.notFound).toBe(true)
  })
  it('reads Nuxt pages in pages/ or app/pages/', () => {
    const result = scan(
      project({ nuxt: '4' }, [
        'app/pages/index.vue',
        'app/pages/(marketing)/pricing.vue',
        'app/pages/users/[id].vue',
        'app/pages/404.vue',
      ]),
    )
    expect(result.router).toBe('nuxt')
    expect(result.static).toEqual(['/', '/404', '/pricing'])
    expect(result.dynamic).toEqual(['/users/[id]'])
    expect(result.notFound).toBe(false)
  })
})

describe('Pages Router api folders', () => {
  it('skips only the root pages/api', () => {
    const root = mkdtempSync(join(tmpdir(), 'spine-api-pages-'))
    try {
      for (const file of ['api/health.ts', 'docs/api.tsx', 'docs/api/auth.tsx', 'index.tsx']) {
        mkdirSync(dirname(join(root, 'pages', file)), { recursive: true })
        writeFileSync(join(root, 'pages', file), '')
      }
      const found = scanFileRoutes({ router: 'next-pages', dir: join(root, 'pages') })
      expect(found.static).toEqual(['/', '/docs/api', '/docs/api/auth'])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
