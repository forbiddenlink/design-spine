import { describe, expect, it } from 'vitest'
import { parseBrowsers, validateManifest } from '../src/lib/manifest.ts'

const valid = {
  baseUrl: 'http://localhost:3000',
  viewports: [390, 1280],
  themes: { light: 'light', dark: 'dark', method: 'media' },
  routes: [{ path: '/', states: [{ name: 'ideal' }] }],
}

describe('manifest preflight', () => {
  it('accepts existing manifests without requiring new fields', () => {
    expect(validateManifest(valid)).toEqual(valid)
  })
  it('fills viewports and themes when a hand-written manifest leaves them out', () => {
    const minimal = { baseUrl: valid.baseUrl, routes: valid.routes }
    expect(validateManifest(minimal)).toEqual({
      ...minimal,
      viewports: [390, 1280],
      themes: { light: 'light', dark: 'dark', method: 'media' },
    })
    expect(minimal).not.toHaveProperty('viewports')
  })
  it('keeps browsers optional and accepts a list of engines', () => {
    expect(validateManifest(valid)).not.toHaveProperty('browsers')
    const withBrowsers = { ...valid, browsers: ['chromium', 'firefox', 'webkit'] }
    expect(validateManifest(withBrowsers)).toEqual(withBrowsers)
  })
  it('names the unknown browser and the valid ones', () => {
    expect(() => validateManifest({ ...valid, browsers: ['chromium', 'edge'] })).toThrow(
      /manifest browsers: unknown browser "edge". Use chromium, firefox, webkit./,
    )
    expect(() => validateManifest({ ...valid, browsers: [] })).toThrow(/non-empty list/)
    expect(() => validateManifest({ ...valid, browsers: ['firefox', 'firefox'] })).toThrow(
      /duplicate browsers/,
    )
    expect(() => validateManifest({ ...valid, browsers: 'firefox' })).toThrow(/non-empty list/)
  })
  it('parses a --browser list with the flag named in the error', () => {
    expect(parseBrowsers(['firefox', 'webkit'], '--browser')).toEqual(['firefox', 'webkit'])
    expect(() => parseBrowsers(['safari'], '--browser')).toThrow(/--browser: unknown browser/)
  })
  it.each([
    { ...valid, viewports: [] },
    { ...valid, viewports: [0] },
    { ...valid, viewports: [390, 390] },
    { ...valid, themes: { ...valid.themes, method: 'unknown' } },
    { ...valid, baseUrl: 'file:///etc/passwd' },
    { ...valid, routes: [{ path: '//external.test', states: [{ name: 'ideal' }] }] },
    { ...valid, routes: [{ path: '/', states: [{ name: '' }] }] },
    { ...valid, routes: [{ path: '/', states: [{ name: 'ideal', typo: true }] }] },
    { ...valid, routes: [{ path: '/', states: [{ name: 'ideal', expectStatus: 99 }] }] },
    { ...valid, routes: [{ path: '/', states: [{ name: 'ideal', expectStatus: '404' }] }] },
    {
      ...valid,
      routes: [
        { path: '/', states: [{ name: 'ideal', initScripts: [{ localStorage: { a: 1 } }] }] },
      ],
    },
  ])('rejects malformed configuration before capture', (value) => {
    expect(() => validateManifest(value)).toThrow('manifest')
  })
})

it.each([
  { ...valid, themes: { ...valid.themes, method: ['class'] } },
  { ...valid, capture: { animations: ['disabled'] } },
  {
    ...valid,
    routes: [
      {
        path: '/',
        states: [{ name: 'ideal', steps: [{ action: ['click'], selector: 'button' }] }],
      },
    ],
  },
])('rejects arrays masquerading as enum strings', (value) => {
  expect(() => validateManifest(value)).toThrow('manifest')
})

it.each(['2026-10-10T12:00:00', '2026-10-10'])(
  'rejects a capture clock %s without a UTC offset',
  (clock) => {
    expect(() => validateManifest({ ...valid, capture: { clock } })).toThrow('capture.clock')
  },
)
it.each(['2026-10-10T12:00:00Z', '2026-10-10T12:00:00+02:00'])(
  'accepts a capture clock %s with an explicit offset',
  (clock) => {
    expect(validateManifest({ ...valid, capture: { clock } }).capture?.clock).toBe(clock)
  },
)

describe('themes.only', () => {
  it('accepts a single forced theme', () => {
    const m = { ...valid, themes: { ...valid.themes, only: 'dark' } }
    expect(validateManifest(m).themes.only).toBe('dark')
  })
  it('rejects an unknown theme name', () => {
    expect(() => validateManifest({ ...valid, themes: { ...valid.themes, only: 'blue' } })).toThrow(
      'themes.only',
    )
  })
})

describe('unknown option hints', () => {
  it('suggests the option a top-level typo meant', () => {
    expect(() => validateManifest({ ...valid, viewport: [390] })).toThrow(
      'manifest viewport: unknown option. Did you mean "viewports"?',
    )
  })
  it('suggests a nested option that differs only in case', () => {
    expect(() => validateManifest({ ...valid, themes: { ...valid.themes, Only: 'dark' } })).toThrow(
      'manifest themes.Only: unknown option. Did you mean "only"?',
    )
  })
  it('lists the valid options when nothing is close', () => {
    expect(() => validateManifest({ ...valid, screenshots: true })).toThrow(
      'manifest screenshots: unknown option. Valid options: baseUrl, viewports, themes, browsers, initScripts, routes, capture',
    )
  })
})
