import { describe, expect, it } from 'vitest'
import { parseTileId, routeSlug, runIdFromDate, tileFilename, tileId } from '../src/lib/names.ts'

describe('tile names', () => {
  it('builds route__state__vw__theme.png', () => {
    expect(tileFilename('/pricing', 'ideal', 390, 'dark')).toBe('pricing__ideal__390__dark.png')
  })
  it('maps root to home and nested paths to dashes', () => {
    expect(routeSlug('/')).toBe('home')
    expect(tileId('/a/b/', 'empty', 1280, 'light')).toBe('a-b__empty__1280__light')
  })
  it('sanitizes query strings, spaces and unsafe characters', () => {
    expect(routeSlug('/search?q=a b')).toBe('search')
    expect(tileFilename('/x', 'has data!', 390, 'light')).toBe('x__has-data__390__light.png')
  })
  it('keeps non-ASCII routes distinct instead of collapsing them to home', () => {
    expect(routeSlug('/关于')).toBe('u5173u4e8e')
    expect(routeSlug('/контакты')).not.toBe('home')
    expect(routeSlug('/关于')).not.toBe(routeSlug('/контакты'))
    expect(routeSlug('/a/é')).toBe('a-ue9')
  })
  it('leaves current ASCII slugs unchanged so existing baselines keep their filenames', () => {
    expect(routeSlug('/')).toBe('home')
    expect(routeSlug('/blog/[slug]')).toBe('blog-[slug]')
    expect(routeSlug('/docs/[...path]')).toBe('docs-[...path]')
    expect(routeSlug('/about-us/team_2.0')).toBe('about-us-team_2.0')
    expect(routeSlug('/search?q=a b')).toBe('search')
  })
  it('leaves a chromium tile id and filename byte-identical to the pre-browser format', () => {
    // Literal strings, not derived from tileId, so a change to the format fails here.
    expect(tileId('/pricing', 'ideal', 390, 'dark')).toBe('pricing__ideal__390__dark')
    expect(tileId('/pricing', 'ideal', 390, 'dark', 'chromium')).toBe('pricing__ideal__390__dark')
    expect(tileFilename('/a/b/', 'has data!', 1280, 'light', 'chromium')).toBe(
      'a-b__has-data__1280__light.png',
    )
    expect(tileId('/', 'ideal', 1280, 'light')).toBe('home__ideal__1280__light')
  })
  it('adds a trailing browser segment for other engines only', () => {
    expect(tileId('/pricing', 'ideal', 390, 'light', 'firefox')).toBe(
      'pricing__ideal__390__light__firefox',
    )
    expect(tileFilename('/pricing', 'ideal', 390, 'dark', 'webkit')).toBe(
      'pricing__ideal__390__dark__webkit.png',
    )
  })
  it('reads the theme and browser back from a tile id', () => {
    expect(parseTileId('home__ideal__390__dark')).toEqual({ browser: 'chromium', theme: 'dark' })
    expect(parseTileId('home__ideal__390__light__webkit')).toEqual({
      browser: 'webkit',
      theme: 'light',
    })
  })
  it('makes filesystem-safe run ids', () => {
    expect(runIdFromDate(new Date('2026-10-01T12:34:56.789Z'))).toBe('2026-10-01T12-34-56-789Z')
  })
})
