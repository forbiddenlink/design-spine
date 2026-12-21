import { describe, expect, it } from 'vitest'
import {
  assertReachable,
  classifyFailedRequest,
  explainLaunchError,
  isAbortedPrefetch,
  markUnappliedDarkTheme,
  planJobs,
  requestFailureCode,
  retryDelayMs,
} from '../src/lib/capture.ts'
import { tileId } from '../src/lib/names.ts'
import type { Manifest } from '../src/lib/types.ts'

const manifest: Manifest = {
  baseUrl: 'http://localhost:3000',
  viewports: [390, 1280],
  themes: { light: 'light', dark: 'dark', method: 'media' },
  routes: [{ path: '/a/b', states: [{ name: 'ideal' }, { name: 'loading', todo: true }] }],
}

it('preserves HTTP/2 failure codes without recording arbitrary error details', () => {
  expect(requestFailureCode('net::ERR_HTTP2_PROTOCOL_ERROR')).toBe('net::ERR_HTTP2_PROTOCOL_ERROR')
  expect(requestFailureCode('net::ERR_FAILED at https://example.test/?token=private')).toBe(
    'net::ERR_FAILED',
  )
  expect(requestFailureCode('Unexpected https://example.test/?token=private')).toBe(
    'Network request failed',
  )
  expect(requestFailureCode(undefined)).toBe('Network request failed')
})

describe('capture planning', () => {
  it('plans chromium only by default, with the same ids as before browsers existed', () => {
    const { jobs, coverage } = planJobs(manifest)
    expect(jobs.every((j) => j.browser === 'chromium')).toBe(true)
    expect(jobs.map((j) => tileId(j.route, j.state.name, j.viewport, j.theme))).toEqual(
      coverage.filter((c) => c.outcome === 'planned').map((c) => c.id),
    )
    expect(coverage.every((c) => !c.id.endsWith('__chromium'))).toBe(true)
  })
  it('plans a tile per browser, keeping chromium ids and adding a suffix to the rest', () => {
    const base = planJobs(manifest).coverage
    const { jobs, coverage } = planJobs({ ...manifest, browsers: ['chromium', 'firefox'] })
    expect(coverage).toHaveLength(base.length * 2)
    const ids = new Set(coverage.map((c) => c.id))
    for (const c of base) {
      expect(ids.has(c.id)).toBe(true)
      expect(ids.has(`${c.id}__firefox`)).toBe(true)
    }
    expect(new Set(jobs.map((j) => j.browser))).toEqual(new Set(['chromium', 'firefox']))
  })
  it('lets an explicit browser list override the manifest', () => {
    const { jobs } = planJobs({ ...manifest, browsers: ['webkit'] }, undefined, ['chromium'])
    expect(jobs.every((j) => j.browser === 'chromium')).toBe(true)
  })
  it('explains a missing engine binary with the install command, not a stack', () => {
    const raw = new Error(
      "browserType.launch: Executable doesn't exist at /x/firefox-1/firefox\n╔═══╗\n║ Looks like Playwright was just installed ║",
    )
    const err = explainLaunchError('firefox', raw)
    expect(err.message).toContain('npx playwright install firefox')
    expect(err.message).not.toContain('╔')
    expect(explainLaunchError('webkit', raw).message).toContain('npx playwright install webkit')
    expect(explainLaunchError('webkit', new Error('boom\nstack')).message).toBe(
      'Could not launch webkit: boom',
    )
  })
  it('keeps the documented state/viewport/theme matrix and skips todo states', () => {
    const { jobs, coverage } = planJobs(manifest)
    expect(jobs).toHaveLength(4)
    expect(new Set(jobs.map((job) => `${job.viewport}/${job.theme}`)).size).toBe(4)
    expect(coverage.filter((entry) => entry.outcome === 'skipped')).toHaveLength(4)
    expect(coverage).toHaveLength(8)
  })
  it('plans only the forced theme with unchanged tile ids when themes.only is set', () => {
    const { jobs, coverage } = planJobs({
      ...manifest,
      themes: { ...manifest.themes, only: 'dark' },
    })
    expect(jobs.map((j) => j.theme)).toEqual(['dark', 'dark'])
    expect(coverage.every((c) => c.theme === 'dark')).toBe(true)
    expect(jobs.map((j) => tileId(j.route, j.state.name, j.viewport, j.theme))).toEqual(
      planJobs(manifest)
        .jobs.filter((j) => j.theme === 'dark')
        .map((j) => tileId(j.route, j.state.name, j.viewport, j.theme)),
    )
  })
  it('keeps unfinished dynamic params out of captures and records explicit exclusions', () => {
    const { jobs, coverage } = planJobs({
      ...manifest,
      routes: [
        { path: '/blog/[slug]', params: { slug: 'TODO' }, states: [{ name: 'ideal' }] },
        { path: '/admin', states: [{ name: 'ideal', exclude: 'Not part of this release' }] },
      ],
    })
    expect(jobs).toHaveLength(0)
    expect(coverage.filter((entry) => entry.outcome === 'skipped')).toHaveLength(4)
    expect(coverage.filter((entry) => entry.outcome === 'excluded')).toHaveLength(4)
  })
  it('rejects routes that map to the same existing filename before capture overwrites evidence', () => {
    const colliding = {
      ...manifest,
      routes: [...manifest.routes, { path: '/a-b', states: [{ name: 'ideal' }] }],
    }
    expect(() => planJobs(colliding)).toThrow('same capture filename')
    // Names the routes and does not blame state names when the route slugs collide.
    expect(() => planJobs(colliding)).toThrow(/\/a\/b and \/a-b/)
    expect(() => planJobs(colliding)).not.toThrow('distinct state names')
  })
  it('treats filenames that differ only by case as a collision', () => {
    expect(() =>
      planJobs({
        ...manifest,
        routes: [
          { path: '/About', states: [{ name: 'ideal' }] },
          { path: '/about', states: [{ name: 'ideal' }] },
        ],
      }),
    ).toThrow('same capture filename')
  })
  it('records routes left out by --routes as filtered, not excluded', () => {
    const { coverage } = planJobs(
      {
        ...manifest,
        routes: [...manifest.routes, { path: '/other', states: [{ name: 'ideal' }] }],
      },
      ['/a/b'],
    )
    expect(coverage.filter((e) => e.outcome === 'filtered')).toHaveLength(4)
    expect(coverage.filter((e) => e.outcome === 'excluded')).toHaveLength(0)
    expect(coverage.filter((e) => e.outcome === 'filtered').every((e) => e.reason)).toBe(true)
  })
  it('rejects state names that sanitize to the same filename', () => {
    expect(() =>
      planJobs({
        ...manifest,
        routes: [{ path: '/', states: [{ name: 'has data' }, { name: 'has-data' }] }],
      }),
    ).toThrow('same capture filename')
  })
  it('limits collision checks to selected routes', () => {
    expect(
      planJobs(
        {
          ...manifest,
          routes: [...manifest.routes, { path: '/a-b', states: [{ name: 'ideal' }] }],
        },
        ['/a/b'],
      ).jobs,
    ).toHaveLength(4)
  })
})

describe('retryDelayMs', () => {
  it('uses Retry-After seconds, capped at 10, defaulting to 2s', () => {
    expect(retryDelayMs('3')).toBe(3000)
    expect(retryDelayMs('0')).toBe(0)
    expect(retryDelayMs('120')).toBe(10000)
    expect(retryDelayMs(undefined)).toBe(2000)
    expect(retryDelayMs('Wed, 21 Oct 2026 07:28:00 GMT')).toBe(2000)
    expect(retryDelayMs('-5')).toBe(2000)
  })
})

describe('reachability check', () => {
  it('names the URL and how to fix it when nothing is listening', async () => {
    const { createServer } = await import('node:net')
    const probe = createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const address = probe.address()
    if (!address || typeof address === 'string') throw new Error('No address')
    await new Promise<void>((resolve) => probe.close(() => resolve()))
    await expect(assertReachable(`http://127.0.0.1:${address.port}/`, 2000)).rejects.toThrow(
      /Nothing answered at http:\/\/127\.0\.0\.1:\d+\/ .*Start the app/,
    )
  })
  it('accepts any HTTP response, including errors and redirects', async () => {
    const { createServer } = await import('node:http')
    const server = createServer((_req, res) => {
      res.statusCode = 302
      res.setHeader('location', '/login')
      res.end()
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No address')
    await expect(assertReachable(`http://127.0.0.1:${address.port}/`)).resolves.toBeUndefined()
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })
})

describe('dark theme check', () => {
  const tile = (theme: 'light' | 'dark', imageHash: string, viewport = 390) =>
    ({
      id: `${theme}-${viewport}`,
      route: '/',
      state: 'ideal',
      viewport,
      theme,
      imageHash,
    }) as never
  it('warns only on dark tiles identical to their light twin', () => {
    const tiles = [
      tile('light', 'a'),
      tile('dark', 'a'),
      tile('light', 'b', 1280),
      tile('dark', 'c', 1280),
    ]
    markUnappliedDarkTheme(tiles)
    const warned = (tiles as { id: string; warnings?: string[] }[]).filter(
      (t) => t.warnings?.length,
    )
    expect(warned.map((t) => t.id)).toEqual(['dark-390'])
  })
})

describe('stress states', () => {
  it('adds a stress-<kind> copy of the ideal state per route, keeping manifest overrides', () => {
    const { jobs, coverage } = planJobs({
      ...manifest,
      viewports: [390],
      capture: { stress: ['long-text', 'rtl'] },
      routes: [
        {
          path: '/a',
          states: [
            { name: 'ideal', ready: { selector: 'main' } },
            { name: 'stress-rtl', query: '?lang=ar' },
          ],
        },
        { path: '/b', states: [{ name: 'ideal', todo: true }] },
      ],
    })
    const names = jobs.filter((j) => j.theme === 'light').map((j) => `${j.route} ${j.state.name}`)
    expect(names).toEqual(['/a ideal', '/a stress-rtl', '/a stress-long-text'])
    const longText = jobs.find((j) => j.state.name === 'stress-long-text')
    expect(longText?.state).toMatchObject({ stress: 'long-text', ready: { selector: 'main' } })
    // The manifest's own stress-rtl wins over the generated one.
    expect(jobs.find((j) => j.state.name === 'stress-rtl')?.state.stress).toBeUndefined()
    // A todo source stays todo in its copies.
    expect(coverage.filter((c) => c.route === '/b').every((c) => c.outcome === 'skipped')).toBe(
      true,
    )
  })
})

describe('isAbortedPrefetch', () => {
  const aborted = 'net::ERR_ABORTED'
  it('ignores an aborted request carrying a Next.js prefetch or RSC header', () => {
    expect(
      isAbortedPrefetch(aborted, 'https://example.com/login', { 'next-router-prefetch': '1' }),
    ).toBe(true)
    expect(isAbortedPrefetch(aborted, 'https://example.com/login', { rsc: '1' })).toBe(true)
  })
  it('ignores an aborted request whose URL has an _rsc query param', () => {
    expect(isAbortedPrefetch(aborted, 'https://example.com/login?_rsc=abc12', {})).toBe(true)
    expect(isAbortedPrefetch(aborted, 'https://example.com/a?x=1&_rsc=abc12', {})).toBe(true)
  })
  it('keeps aborted non-prefetch requests and other failures', () => {
    expect(isAbortedPrefetch(aborted, 'https://example.com/api/data', {})).toBe(false)
    expect(isAbortedPrefetch(aborted, 'https://example.com/x?not_rsc=1', {})).toBe(false)
    expect(
      isAbortedPrefetch('net::ERR_CONNECTION_REFUSED', 'https://example.com/a?_rsc=1', {
        rsc: '1',
      }),
    ).toBe(false)
    expect(isAbortedPrefetch(undefined, 'https://example.com/a?_rsc=1', {})).toBe(false)
  })
})

describe('classifyFailedRequest', () => {
  const aborted = 'net::ERR_ABORTED'
  const url = 'https://example.com/product'
  it('warns on a cancelled Server Action', () => {
    expect(classifyFailedRequest(aborted, url, { 'next-action': 'abc' }, 'fetch')).toBe('warn')
  })
  it('ignores router prefetches and aborted images', () => {
    expect(classifyFailedRequest(aborted, url, { rsc: '1' }, 'fetch')).toBe('ignore')
    expect(classifyFailedRequest(aborted, `${url}/_next/image?w=64`, {}, 'image')).toBe('ignore')
  })
  it('flags other aborts and every non-abort failure', () => {
    expect(classifyFailedRequest(aborted, url, {}, 'fetch')).toBe('flag')
    expect(classifyFailedRequest(aborted, url, {}, 'document')).toBe('flag')
    expect(
      classifyFailedRequest('net::ERR_NAME_NOT_RESOLVED', url, { 'next-action': 'abc' }, 'fetch'),
    ).toBe('flag')
    expect(classifyFailedRequest('net::ERR_FAILED', url, {}, 'image')).toBe('flag')
  })
})
