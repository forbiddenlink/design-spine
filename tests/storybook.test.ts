import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { planJobs, runCapture } from '../src/lib/capture.ts'
import { validateManifest } from '../src/lib/manifest.ts'
import {
  parseStoryIndex,
  readStoryIndex,
  storybookManifest,
  storybookRoot,
  storybookStates,
} from '../src/lib/storybook.ts'

const entry = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: 'T',
  name: 'N',
  importPath: './a.stories.ts',
  type: 'story',
  ...extra,
})

describe('parseStoryIndex', () => {
  it('keeps stories and counts docs, component-test variants and opted-out stories', () => {
    const index = parseStoryIndex({
      v: 5,
      entries: {
        'button--primary': entry('button--primary', { tags: ['dev', 'test'] }),
        'button--docs': entry('button--docs', { type: 'docs' }),
        'button--primary:test': entry('button--primary:test', { subtype: 'test' }),
        'button--hidden': entry('button--hidden', { tags: ['skip-design-spine'] }),
        'card--default': entry('card--default'),
      },
    })
    expect(index).toEqual({
      ids: ['button--primary', 'card--default'],
      docs: 1,
      tests: 1,
      tagged: 1,
    })
  })
  it('reads a v3 stories.json, whose entries have no type', () => {
    const index = parseStoryIndex({
      v: 3,
      stories: { 'a--b': { id: 'a--b', title: 'A', name: 'B' } },
    })
    expect(index.ids).toEqual(['a--b'])
  })
  it('rejects JSON that is not a story index', () => {
    expect(() => parseStoryIndex({ nope: true })).toThrow('Not a Storybook index')
    expect(() => parseStoryIndex(null)).toThrow('Not a Storybook index')
  })
})

describe('readStoryIndex', () => {
  const reply = (status: number, body: unknown = {}) =>
    Promise.resolve({ status, json: async () => body })
  it('falls back to stories.json only on a 404', async () => {
    const seen: string[] = []
    const index = await readStoryIndex('http://sb', (url) => {
      seen.push(url)
      return url.endsWith('index.json')
        ? reply(404)
        : reply(200, { v: 3, stories: { 'x--y': { id: 'x--y' } } })
    })
    expect(seen).toEqual(['http://sb/index.json', 'http://sb/stories.json'])
    expect(index.ids).toEqual(['x--y'])
  })
  it('names the root URL when neither file exists, and does not fall back on a server error', async () => {
    await expect(readStoryIndex('http://sb', () => reply(404))).rejects.toThrow('Storybook root')
    const seen: string[] = []
    await expect(
      readStoryIndex('http://sb', (url) => {
        seen.push(url)
        return reply(500)
      }),
    ).rejects.toThrow('HTTP 500')
    expect(seen).toHaveLength(1)
  })
})

describe('storybook manifest', () => {
  it('keeps the root path, drops the trailing slash and query', () => {
    expect(storybookRoot(new URL('https://x.dev/sb/?path=/story/a'))).toBe('https://x.dev/sb')
    expect(storybookRoot(new URL('http://localhost:6006'))).toBe('http://localhost:6006')
  })
  it('gives each story one state carrying its id, and suffixes names that share a filename', () => {
    const states = storybookStates(['a--b', 'a-b', 'A--B', 'c'])
    expect(states.map((s) => s.name)).toEqual(['a--b', 'a-b-2', 'A--B-3', 'c'])
    expect(states[1]?.query).toBe('id=a-b&viewMode=story')
    expect(states[0]?.ready?.selector).toContain('#storybook-root')
  })
  it('validates and plans one job per story x viewport x theme', () => {
    const manifest = validateManifest(
      storybookManifest('http://localhost:6006', ['a--one', 'a--two']),
    )
    expect(manifest.themes.method).toBe('media')
    expect(manifest.routes).toHaveLength(1)
    const { jobs } = planJobs(manifest)
    expect(jobs).toHaveLength(2 * manifest.viewports.length * 2)
    expect(jobs[0]?.path).toBe('/iframe.html?id=a--one&viewMode=story')
  })
})

describe('plan --storybook, then capture', () => {
  const requested: string[] = []
  const dir = mkdtempSync(join(tmpdir(), 'spine-storybook-'))
  const server = createServer((req, res) => {
    requested.push(req.url ?? '')
    const url = new URL(req.url ?? '/', 'http://x')
    if (url.pathname === '/index.json') {
      res.setHeader('content-type', 'application/json')
      res.end(
        JSON.stringify({
          v: 5,
          entries: {
            'button--primary': entry('button--primary'),
            'button--docs': entry('button--docs', { type: 'docs' }),
            'card--default': entry('card--default'),
          },
        }),
      )
    } else if (url.pathname === '/iframe.html') {
      res.setHeader('content-type', 'text/html')
      res.end(`<html><body><div id="storybook-root"></div><script>
        setTimeout(() => {
          document.getElementById('storybook-root').innerHTML =
            '<p>story ' + new URLSearchParams(location.search).get('id') + '</p>'
        }, 150)
      </script></body></html>`)
    } else {
      res.statusCode = 404
      res.end('missing')
    }
  })
  let base = ''
  beforeAll(async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  })
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('plans the stories, then captures each at every viewport and theme without error', async () => {
    const cli = resolve('src/cli.ts')
    const output = await new Promise<{ status: number | null; text: string }>((done) => {
      const child = spawn(
        process.env.SPINE_CLI_BIN ? resolve(process.env.SPINE_CLI_BIN) : 'bun',
        process.env.SPINE_CLI_BIN
          ? ['plan', '--storybook', base]
          : [cli, 'plan', '--storybook', base],
        { cwd: dir, env: { ...process.env, SPINE_CWD: dir } },
      )
      let text = ''
      child.stdout.on('data', (d) => {
        text += d
      })
      child.stderr.on('data', (d) => {
        text += d
      })
      child.on('close', (status) => done({ status, text }))
    })
    expect(output.status).toBe(0)
    expect(output.text).toContain('Stories from Storybook (2)')
    expect(output.text).toContain('Skipped 1 docs pages')
    expect(output.text).toContain('Storybook theme addon')

    const manifest = validateManifest(
      JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8')),
    )
    expect(manifest.baseUrl).toBe(base)
    expect(manifest.routes[0]?.states.map((s) => s.name)).toEqual([
      'button--primary',
      'card--default',
    ])

    const result = await runCapture({ root: dir, baseUrl: base, concurrency: 2, manifest })
    const tiles = result.run.tiles
    expect(tiles).toHaveLength(2 * manifest.viewports.length * 2)
    for (const tile of tiles) {
      expect(tile.error).toBeUndefined()
      expect(tile.status).toBe(200)
      expect(tile.redirectedTo).toBeUndefined()
    }
    expect(new Set(tiles.map((t) => t.state))).toEqual(
      new Set(['button--primary', 'card--default']),
    )
    expect(requested).toContain('/iframe.html?id=button--primary&viewMode=story')
    expect(requested).toContain('/iframe.html?id=card--default&viewMode=story')
    expect(requested.some((r) => r.includes('button--docs'))).toBe(false)
  }, 60000)
})

describe('a story whose first child is hidden', () => {
  const dir = mkdtempSync(join(tmpdir(), 'spine-storybook-hidden-'))
  const server = createServer((_req, res) => {
    res.setHeader('content-type', 'text/html')
    res.end('<div id="storybook-root"><input type="hidden"><p>story</p></div>')
  })
  afterAll(async () => {
    await new Promise<void>((done) => server.close(() => done()))
    rmSync(dir, { recursive: true, force: true })
  })

  it('is ready once a later child is visible', async () => {
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const manifest = validateManifest(storybookManifest(base, ['a--one']))
    const result = await runCapture({ root: dir, baseUrl: base, concurrency: 2, manifest })
    for (const tile of result.run.tiles) expect(tile.error).toBeUndefined()
  }, 60000)
})
