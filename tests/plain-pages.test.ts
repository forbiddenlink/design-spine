import { expect, it } from 'vitest'
import { plainPages } from '../src/lib/plain-pages.ts'
import type { Manifest } from '../src/lib/types.ts'

it('picks the first state per route that a visitor can open directly', () => {
  const manifest = {
    baseUrl: 'https://example.test/app/',
    viewports: [390, 1440],
    themes: { light: 'light', dark: 'dark', method: 'media' },
    routes: [
      {
        path: '/',
        states: [{ name: 'signed-in', storageState: 'auth.json' }, { name: 'ideal' }],
      },
      { path: '/pricing', states: [{ name: 'ideal', query: 'plan=pro' }] },
      {
        path: '/menu',
        states: [{ name: 'open', steps: [{ action: 'click', selector: 'button' }] }],
      },
      { path: '/todo', states: [{ name: 'ideal', todo: true }] },
    ],
  } as unknown as Manifest
  expect(plainPages(manifest)).toEqual([
    { route: '/', url: 'https://example.test/' },
    { route: '/pricing', url: 'https://example.test/pricing?plan=pro' },
  ])
})
