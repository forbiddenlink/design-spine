import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PNG } from 'pngjs'
import { afterAll, describe, expect, it } from 'vitest'

const root = mkdtempSync(join(tmpdir(), 'spine-cli-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))
const run = join(root, '.design-spine/runs/audit')
const baselines = join(root, '.design-spine/baselines')
mkdirSync(run, { recursive: true })
mkdirSync(baselines, { recursive: true })
const image = (color: number): Buffer => {
  const png = new PNG({ width: 4, height: 4 })
  png.data.fill(color)
  for (let i = 3; i < png.data.length; i += 4) png.data[i] = 255
  return PNG.sync.write(png)
}
writeFileSync(join(run, 'tile.png'), image(0))
writeFileSync(join(baselines, 'tile.png'), image(255))
writeFileSync(
  join(run, 'run.json'),
  JSON.stringify({ id: 'audit', tiles: [{ id: 'tile', file: 'tile.png' }] }),
)
const cli = resolve('src/cli.ts')
function command(
  args: string[],
  cwd = root,
  env: Record<string, string> = {},
): { status: number | null; text: string } {
  const result = spawnSync(
    process.env.SPINE_CLI_BIN ? resolve(process.env.SPINE_CLI_BIN) : 'bun',
    process.env.SPINE_CLI_BIN ? args : [cli, ...args],
    {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, ...env, SPINE_CWD: cwd },
      timeout: 20_000,
    },
  )
  return { status: result.status, text: result.stdout + result.stderr }
}

describe('release version', () => {
  // The action installs the CLI by its `version` default, so a release that bumps one but not
  // the others ships an action that runs an older CLI.
  it('matches across package.json, the CLI and the action default', () => {
    const version = JSON.parse(readFileSync('package.json', 'utf8')).version
    expect(command(['--version']).text.trim()).toBe(version)
    expect(readFileSync('action.yml', 'utf8')).toContain(`default: ${version}\n`)
    // MCP clients see this version in the server handshake.
    expect(readFileSync('src/mcp.ts', 'utf8')).toContain(
      `name: 'design-spine', version: '${version}'`,
    )
  })
})

describe('spine handoff', () => {
  const hroot = mkdtempSync(join(tmpdir(), 'spine-cli-handoff-'))
  afterAll(() => rmSync(hroot, { recursive: true, force: true }))
  const hrun = join(hroot, '.design-spine/runs/r1')
  mkdirSync(hrun, { recursive: true })
  const shot = (() => {
    const png = new PNG({ width: 800, height: 600 })
    png.data.fill(255)
    return PNG.sync.write(png)
  })()
  writeFileSync(join(hrun, 't.png'), shot)
  const hash = createHash('sha256').update(shot).digest('hex')
  writeFileSync(
    join(hrun, 'run.json'),
    JSON.stringify({
      id: 'r1',
      tiles: [
        {
          id: 't',
          file: 't.png',
          route: '/pricing',
          state: 'ideal',
          viewport: 1280,
          theme: 'light',
          status: 200,
        },
      ],
    }),
  )
  writeFileSync(
    join(hrun, 'review.json'),
    JSON.stringify({
      tiles: {
        t: {
          decision: 'reject',
          note: 'Heading clipped',
          updatedAt: '',
          anchor: { x: 400, y: 300, imageHash: hash },
        },
      },
    }),
  )

  it('prints the Markdown brief to stdout by default', () => {
    const result = command(['handoff', '--run', 'r1'], hroot)
    expect(result.status).toBe(0)
    expect(result.text).toContain('# Fix 1 rejected screen')
    expect(result.text).toContain('Heading clipped')
  })

  it('prints JSON and refuses to overwrite --out without --force', () => {
    const json = command(['handoff', '--run', 'r1', '--format', 'json'], hroot)
    expect(JSON.parse(json.text).tiles[0]).toMatchObject({ id: 't', anchor: { stale: false } })
    const out = join(hroot, 'brief.md')
    expect(command(['handoff', '--run', 'r1', '--out', out, '--crop'], hroot).status).toBe(0)
    expect(existsSync(join(hroot, 'brief-crops/t.png'))).toBe(true)
    expect(readFileSync(out, 'utf8')).toContain('brief-crops/t.png')
    const again = command(['handoff', '--run', 'r1', '--out', out], hroot)
    expect(again.status).toBe(2)
    expect(again.text).toContain('--force')
    expect(command(['handoff', '--run', 'r1', '--out', out, '--force'], hroot).status).toBe(0)
  })

  it('rejects --crop without --out and --pr with --format json', () => {
    expect(command(['handoff', '--run', 'r1', '--crop'], hroot).status).toBe(2)
    expect(command(['handoff', '--run', 'r1', '--pr', '3', '--format', 'json'], hroot).status).toBe(
      2,
    )
  })
})

describe('CLI input contracts', () => {
  it.each(['NaN', 'Infinity', '-1', '1.1', 'oops'])(
    'rejects invalid diff threshold %s before writing results',
    (value) => {
      const result = command(['diff', '--run', run, '--threshold', value])
      expect(result.status).toBe(2)
      expect(result.text).toContain('threshold')
    },
  )
  it('uses zero and one as valid threshold boundaries', () => {
    expect(command(['diff', '--run', run, '--threshold', '0']).status).toBe(1)
    expect(command(['diff', '--run', run, '--threshold', '1']).status).toBe(0)
    expect(JSON.parse(readFileSync(join(run, 'diff.json'), 'utf8')).threshold).toBe(1)
  })
  it.each(['0', '-1', '1.5', 'Infinity', 'oops'])(
    'rejects invalid concurrency %s before attempting capture',
    (value) => {
      const result = command(['capture', '--base', 'http://localhost:1', '--concurrency', value])
      expect(result.status).toBe(2)
      expect(result.text).toContain('concurrency')
    },
  )
  it.each(['0', '-1', '1.5', 'oops'])(
    'rejects invalid critique limit %s before invoking Claude',
    (value) => {
      const result = command(['critique', '--run', run, '--limit', value])
      expect(result.status).toBe(2)
      expect(result.text).toContain('limit')
    },
  )
  it.each(['-1', '65536', '1.5', 'oops'])(
    'rejects invalid review port %s before serving',
    (value) => {
      const result = command(['review', '--run', run, '--port', value])
      expect(result.status).toBe(2)
      expect(result.text).toContain('port')
    },
  )
})

describe('diff --json', () => {
  it('prints one JSON object on stdout with boxes, keeps warnings on stderr and the exit code', () => {
    const dir = join(root, '.design-spine/runs/json')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'tile.png'), image(0))
    writeFileSync(join(dir, 'fresh.png'), image(0))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({
        id: 'json',
        tiles: [
          { id: 'tile', file: 'tile.png' },
          { id: 'fresh', file: 'fresh.png' },
        ],
      }),
    )
    const result = spawnSync('bun', [cli, 'diff', '--run', dir, '--json', '--allow-new'], {
      cwd: root,
      encoding: 'utf8',
      env: { ...process.env, SPINE_CWD: root },
      timeout: 20_000,
    })
    expect(result.status).toBe(1)
    const out = JSON.parse(result.stdout)
    expect(out).toMatchObject({ policy: 'pixels', failed: 1, gateReasons: [] })
    expect(out.rows).toEqual([
      {
        id: 'tile',
        result: 'CHANGED',
        ratio: '1.00000',
        diffImage: join(dir, 'diff', 'tile.png'),
        box: { x: 0, y: 0, w: 4, h: 4 },
      },
      { id: 'fresh', result: 'new', ratio: '-' },
    ])
    expect(result.stderr).toContain('no baseline')
  })
})

describe('coverage-aware commands', () => {
  it('fails a missing baseline by default, without requiring a new review of unchanged captures', () => {
    const dir = join(root, '.design-spine/runs/require-baselines')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'required.png'), image(0))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({
        id: 'require-baselines',
        tiles: [{ id: 'required', file: 'required.png' }],
      }),
    )
    const args = ['diff', '--run', dir]
    expect(command([...args, '--allow-new']).status).toBe(0)
    expect(command([...args, '--require-baselines']).status).toBe(1)
    expect(command(args).status).toBe(1)
    expect(JSON.parse(readFileSync(join(dir, 'diff.json'), 'utf8')).policy).toBe(
      'require-baselines',
    )
    writeFileSync(join(baselines, 'required.png'), image(0))
    expect(command(args).status).toBe(0)
    expect(command([...args, '--strict']).status).toBe(1)
    writeFileSync(join(baselines, 'required.png'), image(255))
    expect(command(args).status).toBe(1)
  })

  it('doctor rejects unfinished coverage and accepts a complete manifest', () => {
    const manifest = {
      baseUrl: 'http://localhost:3000',
      viewports: [390],
      themes: { light: 'light', dark: 'dark', method: 'media' },
      routes: [{ path: '/', states: [{ name: 'ideal', todo: true }] }],
    }
    const path = join(root, 'doctor.json')
    writeFileSync(path, JSON.stringify(manifest))
    expect(command(['doctor', '--manifest', path]).status).toBe(1)
    const ideal = manifest.routes[0]?.states[0]
    if (!ideal) throw new Error('Missing fixture state')
    ideal.todo = false
    writeFileSync(path, JSON.stringify(manifest))
    expect(command(['doctor', '--manifest', path]).status).toBe(0)
  })
  it('keeps pixel-only compatibility while strict mode refuses unknown, skipped and pending evidence', () => {
    const dir = join(root, '.design-spine/runs/strict')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'strict.png'), image(0))
    writeFileSync(join(baselines, 'strict.png'), image(0))
    const provenance = { browser: 'test', runtime: 'test', platform: 'test', policy: {} }
    const record = {
      id: 'strict',
      tiles: [
        {
          id: 'strict',
          file: 'strict.png',
          imageHash: createHash('sha256').update(image(0)).digest('hex'),
          recipeHash: 'a'.repeat(64),
        },
      ],
      provenance,
      coverage: [{ id: 'strict', outcome: 'captured' }],
    }
    const save = () => writeFileSync(join(dir, 'run.json'), JSON.stringify(record))
    writeFileSync(
      join(baselines, 'manifest.json'),
      JSON.stringify({ tiles: { strict: { provenance, recipeHash: 'a'.repeat(64) } } }),
    )
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({ tiles: { strict: { decision: 'approve', note: '' } } }),
    )
    save()
    expect(command(['diff', '--run', dir, '--strict']).status).toBe(0)
    writeFileSync(join(dir, 'strict.png'), image(255))
    expect(command(['diff', '--run', dir, '--threshold', '1', '--strict']).status).toBe(1)
    writeFileSync(join(dir, 'strict.png'), image(0))
    record.coverage = []
    save()
    expect(command(['diff', '--run', dir]).status).toBe(0)
    expect(command(['diff', '--run', dir, '--strict']).status).toBe(1)
    record.coverage = [
      { id: 'strict', outcome: 'captured' },
      { id: 'missing', outcome: 'skipped' },
    ]
    save()
    expect(command(['diff', '--run', dir, '--strict']).status).toBe(1)
    record.coverage.pop()
    save()
    writeFileSync(join(dir, 'review.json'), JSON.stringify({ tiles: {} }))
    expect(command(['diff', '--run', dir, '--strict']).status).toBe(1)
  })
})

it('preflights every approved image before changing any baseline', () => {
  const dir = join(root, '.design-spine/runs/promotion')
  mkdirSync(dir, { recursive: true })
  const old = image(255),
    next = image(0)
  for (const file of ['one.png', 'two.png']) {
    writeFileSync(join(dir, file), next)
    writeFileSync(join(baselines, file), old)
  }
  const firstHash = createHash('sha256').update(next).digest('hex')
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({
      id: 'promotion',
      tiles: [
        { id: 'one', file: 'one.png', imageHash: firstHash },
        { id: 'two', file: 'two.png', imageHash: 'a'.repeat(64) },
      ],
    }),
  )
  writeFileSync(
    join(dir, 'review.json'),
    JSON.stringify({
      tiles: { one: { decision: 'approve', note: '' }, two: { decision: 'approve', note: '' } },
    }),
  )
  const manifest = JSON.stringify({ tiles: { one: { run: 'old' }, two: { run: 'old' } } })
  writeFileSync(join(baselines, 'manifest.json'), manifest)
  expect(command(['approve', '--run', dir]).status).toBe(2)
  expect(readFileSync(join(baselines, 'one.png')).equals(old)).toBe(true)
  expect(readFileSync(join(baselines, 'two.png')).equals(old)).toBe(true)
  expect(readFileSync(join(baselines, 'manifest.json'), 'utf8')).toBe(manifest)
})

const project = (files: Record<string, string>): string => {
  const dir = mkdtempSync(join(tmpdir(), 'spine-cli-project-'))
  afterAll(() => rmSync(dir, { recursive: true, force: true }))
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, '..'), { recursive: true })
    writeFileSync(join(dir, path), body)
  }
  return dir
}
const page = 'export default function P(){return null}'

describe('first-run ergonomics', () => {
  it('plan writes ideal-only static routes, loading/error where files exist, and --all-states restores the rest', () => {
    const dir = project({
      'app/page.tsx': page,
      'app/dash/page.tsx': page,
      'app/dash/loading.tsx': page,
      'app/a-b/page.tsx': page,
      'app/a/b/page.tsx': page,
    })
    const result = command(['plan'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('Slug collision: /a-b and /a/b')
    const states = (): Record<string, string[]> =>
      Object.fromEntries(
        JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8')).routes.map(
          (r: { path: string; states: { name: string }[] }) => [
            r.path,
            r.states.map((s) => s.name),
          ],
        ),
      )
    expect(states()['/']).toEqual(['ideal'])
    expect(states()['/dash']).toEqual(['ideal', 'loading'])
    expect(command(['plan', '--all-states', '--force'], dir).status).toBe(0)
    expect(states()['/']).toEqual(['ideal', 'empty', 'loading', 'error', 'partial'])
  })
  it('init does not overwrite an existing manifest and skips plan', () => {
    const dir = project({ 'app/page.tsx': page })
    expect(command(['plan'], dir).status).toBe(0)
    const manifest = `${readFileSync(join(dir, 'design-spine.json'), 'utf8')}\n`
    writeFileSync(join(dir, 'design-spine.json'), manifest)
    const result = command(['init', '--no-capture'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('design-spine.json exists, kept as is')
    expect(readFileSync(join(dir, 'design-spine.json'), 'utf8')).toBe(manifest)
  })
  it('init --no-capture plans, runs doctor and points at capture', () => {
    const dir = project({
      'app/page.tsx': page,
      'app/dash/page.tsx': page,
      'package.json': JSON.stringify({ scripts: { dev: 'next dev' } }),
      'pnpm-lock.yaml': '',
    })
    const result = command(['init', '--no-capture'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('1. plan')
    expect(result.text).toContain('2. doctor')
    expect(result.text).toContain('spine capture --start "pnpm run dev"')
    expect(existsSync(join(dir, 'design-spine.json'))).toBe(true)
  })
  it('init stops before capture with exit 1 when doctor finds unfinished coverage', () => {
    const dir = project({ 'app/page.tsx': page, 'app/[id]/page.tsx': page })
    const result = command(['init'], dir)
    expect(result.status).toBe(1)
    expect(result.text).toContain('unfinished')
    expect(result.text).not.toContain('Run ')
  })
  it('init without an app/ router writes a one-route starter at the dev server port', () => {
    const dir = project({
      'src/main.ts': '',
      'package.json': JSON.stringify({ scripts: { dev: 'vite' } }),
    })
    const result = command(['init', '--no-capture'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('home page only, at http://localhost:5173')
    expect(result.text).toContain('2. doctor')
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.baseUrl).toBe('http://localhost:5173')
    expect(manifest.routes).toEqual([{ path: '/', states: [{ name: 'ideal' }] }])
  })
  it('plan without an app/ router names the sitemap and hand-written options', () => {
    const result = command(['plan'], project({ 'src/main.ts': '' }))
    expect(result.status).toBe(2)
    expect(result.text).toContain('--sitemap <url>')
    expect(result.text).toContain('by hand')
  })
  it('help says which frameworks are scanned and lists commands in workflow order', () => {
    const result = command(['--help'], project({}))
    expect(result.status).toBe(0)
    expect(result.text).toContain('file routes are scanned automatically')
    expect(result.text).toContain('plan --sitemap <url>')
    const order = ['init', 'plan', 'doctor', 'capture', 'review', 'approve', 'diff'].map((name) =>
      result.text.indexOf(`\n  ${name} `),
    )
    expect(order.every((at) => at > 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(result.text).toContain('Typical run:')
  })
  it('plan reads a Next.js pages router beside an app router', () => {
    const dir = project({
      'package.json': JSON.stringify({ dependencies: { next: '16.0.0' } }),
      'app/page.tsx': page,
      'pages/legacy.tsx': page,
      'pages/_app.tsx': page,
      'pages/api/health.ts': page,
    })
    const result = command(['plan'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('Read Next.js App Router and Next.js Pages Router routes.')
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.routes.map((r: { path: string }) => r.path)).toEqual(['/', '/legacy'])
    expect(manifest.themes.method).toBe('media')
    expect(result.text).toContain('following the OS color scheme')
  })
  it('plan uses the next-themes localStorage key only when next-themes is installed', () => {
    const dir = project({
      'package.json': JSON.stringify({ dependencies: { next: '16.0.0', 'next-themes': '0.4.6' } }),
      'app/page.tsx': page,
    })
    const result = command(['plan'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('next-themes found')
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.themes).toMatchObject({ method: 'localStorage', key: 'theme' })
  })
  it('plan --static-only leaves out dynamic routes and warns when the base URL does not answer', () => {
    const dir = project({ 'app/page.tsx': page, 'app/posts/[id]/page.tsx': page })
    const result = command(['plan', '--static-only', '--base', 'http://127.0.0.1:9'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('Left out 1 dynamic routes (--static-only).')
    expect(result.text).toContain('http://127.0.0.1:9 did not answer')
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.routes.map((r: { path: string }) => r.path)).toEqual(['/'])
  })
  it('plan reads SvelteKit routes, follows the OS theme and uses the Vite port', () => {
    const dir = project({
      'package.json': JSON.stringify({
        scripts: { dev: 'vite dev' },
        devDependencies: { '@sveltejs/kit': '3.0.0' },
      }),
      'src/routes/+page.svelte': '',
      'src/routes/blog/[slug=word]/+page.svelte': '',
    })
    const result = command(['plan'], dir)
    expect(result.status).toBe(0)
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.baseUrl).toBe('http://localhost:5173')
    expect(manifest.themes.method).toBe('media')
    expect(manifest.routes.map((r: { path: string }) => r.path)).toEqual(['/', '/blog/[slug]'])
  })
  it('plan prefers Nuxt 4 app/pages over treating app/ as a Next.js app router', () => {
    const dir = project({
      'package.json': JSON.stringify({ dependencies: { nuxt: '4.0.0' } }),
      'app/app.vue': '',
      'app/pages/index.vue': '',
      'app/pages/users/[id].vue': '',
    })
    const result = command(['plan'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('Read Nuxt routes.')
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.routes.map((r: { path: string }) => r.path)).toEqual(['/', '/users/[id]'])
  })
  it('doctor groups unfinished tiles per route and state, with --verbose for every tile', () => {
    const dir = project({
      'design-spine.json': JSON.stringify({
        baseUrl: 'http://localhost:3000',
        viewports: [390, 1280],
        themes: { light: 'light', dark: 'dark', method: 'media' },
        routes: [{ path: '/', states: [{ name: 'ideal' }, { name: 'loading', todo: true }] }],
      }),
    })
    const grouped = command(['doctor'], dir)
    expect(grouped.status).toBe(1)
    expect(grouped.text).toContain('/ · loading (4 tiles)')
    expect(grouped.text.split('\n').filter((l) => l.includes('__loading__'))).toHaveLength(0)
    const verbose = command(['doctor', '--verbose'], dir)
    expect(verbose.status).toBe(1)
    expect(verbose.text.split('\n').filter((l) => l.includes('__loading__'))).toHaveLength(4)
  })
  it('capture falls back to the manifest baseUrl and stops before writing a run when nothing answers', () => {
    const dir = project({
      'design-spine.json': JSON.stringify({
        baseUrl: 'http://127.0.0.1:1',
        viewports: [390],
        themes: { light: 'light', dark: 'dark', method: 'media' },
        routes: [{ path: '/', states: [{ name: 'ideal' }] }],
      }),
    })
    const result = command(['capture', '--concurrency', '2'], dir)
    expect(result.status).toBe(2)
    expect(result.text).toContain('Nothing answered at http://127.0.0.1:1/')
    // A stopped dev server must not replace the last good run as "latest".
    expect(existsSync(join(dir, '.design-spine/runs'))).toBe(false)
    expect(existsSync(join(dir, '.design-spine/latest'))).toBe(false)
  })
  it('capture errors clearly when there is no base URL anywhere', () => {
    const dir = project({ 'design-spine.json': JSON.stringify({ routes: [] }) })
    const result = command(['capture'], dir)
    expect(result.status).toBe(2)
    expect(result.text).toContain('No base URL')
  })
  it('report refuses to overwrite unless --force', () => {
    const out = join(root, 'report.html')
    expect(command(['report', '--run', run, '--out', out]).status).toBe(0)
    expect(command(['report', '--run', run, '--out', out]).text).toContain('--force')
    expect(command(['report', '--run', run, '--out', out]).status).toBe(2)
    expect(command(['report', '--run', run, '--out', out, '--force']).status).toBe(0)
  })
  it('diff fails on tiles without a baseline and says how to approve or allow them', () => {
    const dir = join(root, '.design-spine/runs/fresh')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'fresh-tile.png'), image(0))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: 'fresh', tiles: [{ id: 'fresh-tile', file: 'fresh-tile.png' }] }),
    )
    const result = command(['diff', '--run', dir])
    expect(result.status).toBe(1)
    expect(result.text).toContain('1 tiles have no baseline. Run `spine approve` after review')
    expect(result.text).toContain('Pass --allow-new')
  })
  it('lint and status default to app when there is no src', () => {
    const dir = project({ 'app/x.tsx': 'export const x = <div className="p-[13px]" />' })
    expect(command(['lint'], dir).text).toContain('Arbitrary values: 1')
    expect(JSON.parse(command(['status'], dir).text).lintCount).toBe(1)
  })
})

describe('fail-closed state files', () => {
  it('lint refuses a corrupt baseline instead of treating it as missing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'spine-lint-'))
    mkdirSync(join(dir, 'src'), { recursive: true })
    mkdirSync(join(dir, '.design-spine'), { recursive: true })
    writeFileSync(join(dir, 'src/a.tsx'), '<div className="p-[3px] m-[5px]" />\n')
    const lint = (args: string[]) =>
      spawnSync('bun', [cli, 'lint', ...args], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, SPINE_CWD: dir },
        timeout: 20_000,
      })
    for (const bad of ['{"count":', '{}', '{"count":"2"}']) {
      writeFileSync(join(dir, '.design-spine/lint-baseline.json'), bad)
      const result = lint([])
      expect(result.status).toBe(2)
      expect(result.stdout + result.stderr).toContain('lint-baseline.json')
      expect(readFileSync(join(dir, '.design-spine/lint-baseline.json'), 'utf8')).toBe(bad)
    }
    rmSync(dir, { recursive: true, force: true })
  })
  it('approve preserves an unreadable baseline manifest', () => {
    const dir = join(root, '.design-spine/runs/corrupt-manifest')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'cm.png'), image(0))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: 'corrupt-manifest', tiles: [{ id: 'cm', file: 'cm.png' }] }),
    )
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({ tiles: { cm: { decision: 'approve', note: '' } } }),
    )
    writeFileSync(join(baselines, 'manifest.json'), '{"tiles":{"other":')
    const result = command(['approve', '--run', dir])
    expect(result.status).toBe(2)
    expect(result.text).toContain('manifest.json')
    expect(readFileSync(join(baselines, 'manifest.json'), 'utf8')).toBe('{"tiles":{"other":')
    rmSync(join(baselines, 'manifest.json'))
  })
})

describe('run record containment', () => {
  it.each(['../../escaped.png', '/tmp/escaped.png', 'sub/dir.png', 'tile.txt'])(
    'refuses a run.json tile file %s',
    (file) => {
      const dir = join(root, '.design-spine/runs/escape')
      mkdirSync(dir, { recursive: true })
      writeFileSync(
        join(dir, 'run.json'),
        JSON.stringify({ id: 'escape', tiles: [{ id: 't', file }] }),
      )
      writeFileSync(
        join(dir, 'review.json'),
        JSON.stringify({ tiles: { t: { decision: 'approve', note: '' } } }),
      )
      const result = command(['approve', '--run', dir])
      expect(result.status).toBe(2)
      expect(result.text).toContain('run.json')
    },
  )
})

describe('CLI exit codes and outputs', () => {
  it('maps usage errors to exit 2 so they differ from unfinished coverage', () => {
    expect(command(['doctor', '--bogus']).status).toBe(2)
    expect(command(['--help']).status).toBe(0)
  })
  it('report refuses to write through a dangling symlink', () => {
    const target = join(root, 'symlink-target.html')
    const link = join(root, 'report-link.html')
    symlinkSync(target, link)
    const result = command(['report', '--run', run, '--out', link])
    expect(result.status).toBe(2)
    expect(existsSync(target)).toBe(false)
  })
})

it('critique kills a hung claude process at the timeout and records an error', () => {
  const dir = join(root, '.design-spine/runs/hung')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'hung.png'), image(0))
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({ id: 'hung', tiles: [{ id: 'hung', file: 'hung.png' }] }),
  )
  const bin = join(root, 'fake-claude.sh')
  writeFileSync(bin, '#!/bin/sh\nsleep 30\n', { mode: 0o755 })
  const started = Date.now()
  const result = command(['critique', '--run', dir, '--claude-bin', bin, '--timeout', '1'])
  expect(result.status).toBe(1)
  expect(result.text).toContain('1 tile(s) failed to critique')
  expect(Date.now() - started).toBeLessThan(8000)
  const critique = JSON.parse(readFileSync(join(dir, 'critique.json'), 'utf8'))
  expect(critique.tiles.hung.verdict).toBe('error')
  expect(critique.tiles.hung.error).toContain('timed out')
})

it('critique records why claude failed when it prints the reason to stdout', () => {
  const dir = join(root, '.design-spine/runs/signedout')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'out.png'), image(0))
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({ id: 'signedout', tiles: [{ id: 'out', file: 'out.png' }] }),
  )
  const bin = join(root, 'fake-claude-signed-out.sh')
  writeFileSync(bin, '#!/bin/sh\necho "Authentication error: run claude login"\nexit 1\n', {
    mode: 0o755,
  })
  expect(command(['critique', '--run', dir, '--claude-bin', bin]).status).toBe(1)
  const critique = JSON.parse(readFileSync(join(dir, 'critique.json'), 'utf8'))
  expect(critique.tiles.out.error).toBe('claude exited 1: Authentication error: run claude login')
})

it('critique --only-changed sends only tiles the last diff did not pass', () => {
  const dir = join(root, '.design-spine/runs/changedonly')
  mkdirSync(dir, { recursive: true })
  for (const id of ['same', 'moved', 'fresh']) writeFileSync(join(dir, `${id}.png`), image(0))
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({
      id: 'changedonly',
      tiles: ['same', 'moved', 'fresh'].map((id) => ({ id, file: `${id}.png` })),
    }),
  )
  const bin = join(root, 'fake-claude-changed.sh')
  writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  const missing = command(['critique', '--run', dir, '--only-changed', '--claude-bin', bin])
  expect(missing.status).toBe(2)
  expect(missing.text).toContain('spine diff --run changedonly')
  writeFileSync(
    join(dir, 'diff.json'),
    JSON.stringify({
      rows: [
        { id: 'same', result: 'ok', ratio: '0' },
        { id: 'moved', result: 'CHANGED', ratio: '0.2' },
        { id: 'fresh', result: 'new', ratio: '-' },
      ],
    }),
  )
  command(['critique', '--run', dir, '--only-changed', '--claude-bin', bin])
  const critique = JSON.parse(readFileSync(join(dir, 'critique.json'), 'utf8'))
  expect(Object.keys(critique.tiles).sort()).toEqual(['fresh', 'moved'])
})

describe('baseline integrity', () => {
  const setup = (name: string) => {
    const dir = join(root, `.design-spine/runs/${name}`)
    mkdirSync(dir, { recursive: true })
    const bytes = image(17)
    writeFileSync(join(dir, `${name}.png`), bytes)
    const hash = createHash('sha256').update(bytes).digest('hex')
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: name, tiles: [{ id: name, file: `${name}.png`, imageHash: hash }] }),
    )
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({ tiles: { [name]: { decision: 'approve', note: '' } } }),
    )
    return { dir, hash }
  }
  it('approve warns when git ignores the baselines it wrote', () => {
    const repo = mkdtempSync(join(tmpdir(), 'spine-ignored-'))
    try {
      spawnSync('git', ['init', '-q'], { cwd: repo })
      writeFileSync(join(repo, '.gitignore'), '*.png\n')
      const dir = join(repo, '.design-spine/runs/ign')
      mkdirSync(dir, { recursive: true })
      const bytes = image(9)
      writeFileSync(join(dir, 'ign.png'), bytes)
      writeFileSync(
        join(dir, 'run.json'),
        JSON.stringify({ id: 'ign', tiles: [{ id: 'ign', file: 'ign.png' }] }),
      )
      writeFileSync(
        join(dir, 'review.json'),
        JSON.stringify({ tiles: { ign: { decision: 'approve', note: '' } } }),
      )
      const result = command(['approve', '--run', dir], repo)
      expect(result.status).toBe(0)
      expect(result.text).toContain('1 baseline file is ignored by git')
      expect(result.text).toContain('!/.design-spine/baselines/')
      writeFileSync(join(repo, '.gitignore'), '*.png\n!/.design-spine/baselines/*.png\n')
      expect(command(['approve', '--run', dir], repo).text).not.toContain('ignored by git')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
  it('approve --dry-run lists promotions and writes nothing', () => {
    const { dir } = setup('dry')
    const before = existsSync(join(baselines, 'manifest.json'))
      ? readFileSync(join(baselines, 'manifest.json'), 'utf8')
      : null
    const result = command(['approve', '--run', dir, '--dry-run'])
    expect(result.status).toBe(0)
    expect(result.text).toContain('dry')
    expect(existsSync(join(baselines, 'dry.png'))).toBe(false)
    const after = existsSync(join(baselines, 'manifest.json'))
      ? readFileSync(join(baselines, 'manifest.json'), 'utf8')
      : null
    expect(after).toBe(before)
  })
  it('approve records the baseline image hash and strict diff refuses an edited baseline', () => {
    const { dir, hash } = setup('pinned')
    expect(command(['approve', '--run', dir]).status).toBe(0)
    const manifest = JSON.parse(readFileSync(join(baselines, 'manifest.json'), 'utf8'))
    expect(manifest.tiles.pinned.imageHash).toBe(hash)
    // The strict gate compares these on later byte-identical captures.
    expect(manifest.tiles.pinned.findings).toEqual([])
    writeFileSync(join(baselines, 'pinned.png'), image(200))
    const result = command(['diff', '--run', dir, '--strict', '--threshold', '1'])
    expect(result.status).toBe(1)
    expect(result.text).toContain('modified-baseline')
  })
})

it('diff --summary appends a Markdown summary and keeps the exit code', () => {
  const dir = join(root, '.design-spine/runs/summary')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'sum.png'), image(0))
  writeFileSync(join(baselines, 'sum.png'), image(255))
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({ id: 'summary', tiles: [{ id: 'a|<b>', file: 'sum.png' }] }),
  )
  const file = join(root, 'step-summary.md')
  writeFileSync(file, 'existing\n')
  const result = command(['diff', '--run', dir, '--summary', file])
  expect(result.status).toBe(1)
  const text = readFileSync(file, 'utf8')
  expect(text.startsWith('existing\n<!-- design-spine -->')).toBe(true)
  expect(text).toContain('## Design Spine: failed')
  expect(text).toContain('| a\\|&lt;b&gt; | CHANGED |')
})

it('diff writes diff images only for tiles with changed pixels', () => {
  const dir = join(root, '.design-spine/runs/diffimg')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'same.png'), image(9))
  writeFileSync(join(baselines, 'same.png'), image(9))
  writeFileSync(join(dir, 'changed.png'), image(0))
  writeFileSync(join(baselines, 'changed.png'), image(255))
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({
      id: 'diffimg',
      tiles: [
        { id: 'same', file: 'same.png' },
        { id: 'changed', file: 'changed.png' },
      ],
    }),
  )
  command(['diff', '--run', dir])
  expect(existsSync(join(dir, 'diff/same.png'))).toBe(false)
  expect(existsSync(join(dir, 'diff/changed.png'))).toBe(true)
})

it('critique runs claude outside the target repo with project settings and MCP off', () => {
  const dir = join(root, '.design-spine/runs/isolated')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'iso.png'), image(0))
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({
      id: 'isolated',
      tiles: [{ id: 'iso', file: 'iso.png', path: '/account?token=secret-value', state: 'ideal' }],
    }),
  )
  const log = join(root, 'claude-call.txt')
  const bin = join(root, 'record-claude.sh')
  writeFileSync(
    bin,
    `#!/bin/sh\n{ pwd; echo "$@"; env; echo "---PROMPT---"; cat; } > "${log}"\necho '{"result":"{\\"verdict\\":\\"pass\\",\\"issues\\":[]}"}'\n`,
    { mode: 0o755 },
  )
  expect(
    command(['critique', '--run', dir, '--claude-bin', bin], root, { SPINE_TEST_SECRET: 'x' })
      .status,
  ).toBe(0)
  const [head = '', promptText = ''] = readFileSync(log, 'utf8').split('---PROMPT---\n')
  const [cwd = '', argv = '', ...envLines] = head.split('\n')
  const prompt = promptText.split('\n')
  // The temp cwd is already removed, so compare paths as text.
  for (const repo of [root, realpathSync(root)]) expect(cwd.startsWith(repo)).toBe(false)
  expect(argv).toContain('--strict-mcp-config')
  expect(argv).toContain('--setting-sources user')
  expect(argv).toContain('--tools Read')
  // Only allowlisted variables reach the child, so a stray secret in the shell cannot leak.
  expect(envLines.some((line) => line.startsWith('SPINE_TEST_SECRET='))).toBe(false)
  expect(envLines.some((line) => line.startsWith('PATH='))).toBe(true)
  expect(prompt.join('\n')).not.toContain('secret-value')
  expect(prompt.join('\n')).toContain(join(dir, 'iso.png'))
})

describe('CLI messages and limits', () => {
  it('rejects an unbounded concurrency', () => {
    const result = command(['capture', '--base', 'http://localhost:1', '--concurrency', '500'])
    expect(result.status).toBe(2)
    expect(result.text).toContain('concurrency')
  })
  it('names the manifest file when its JSON is broken', () => {
    const path = join(root, 'broken-manifest.json')
    writeFileSync(path, '{"baseUrl":')
    const result = command(['doctor', '--manifest', path])
    expect(result.status).toBe(2)
    expect(result.text).toContain('broken-manifest.json')
  })
  it('points at spine plan when the manifest is missing', () => {
    const result = command(['doctor', '--manifest', join(root, 'nope.json')])
    expect(result.status).toBe(2)
    expect(result.text).toContain('spine plan')
  })
})

describe('audit round 3', () => {
  const runWith = (name: string, tiles: { id: string; file: string }[], approve: string[] = []) => {
    const dir = join(root, `.design-spine/runs/${name}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ id: name, tiles }))
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({
        tiles: Object.fromEntries(approve.map((id) => [id, { decision: 'approve', note: '' }])),
      }),
    )
    return dir
  }

  describe.each(['null', '{"tiles":null}', '[]', '{"tiles":[]}', '{"tiles":7}'])(
    'baseline manifest %s',
    (manifest) => {
      it('makes approve exit 2 before writing a PNG and leaves the manifest untouched', () => {
        const dir = runWith('shape-a', [{ id: 'shapea', file: 'shapea.png' }], ['shapea'])
        writeFileSync(join(dir, 'shapea.png'), image(0))
        writeFileSync(join(baselines, 'manifest.json'), manifest)
        try {
          const result = command(['approve', '--run', dir])
          expect(result.status).toBe(2)
          expect(result.text).toContain('Invalid')
          expect(result.text).not.toContain('TypeError')
          expect(existsSync(join(baselines, 'shapea.png'))).toBe(false)
          expect(readFileSync(join(baselines, 'manifest.json'), 'utf8')).toBe(manifest)
        } finally {
          rmSync(join(baselines, 'manifest.json'))
        }
      })
      it('makes diff exit 2 with a clear message', () => {
        const dir = runWith('shape-d', [{ id: 'shaped', file: 'shaped.png' }])
        writeFileSync(join(dir, 'shaped.png'), image(0))
        writeFileSync(join(baselines, 'manifest.json'), manifest)
        try {
          const result = command(['diff', '--run', dir])
          expect(result.status).toBe(2)
          expect(result.text).toContain('Invalid')
          expect(result.text).not.toContain('TypeError')
        } finally {
          rmSync(join(baselines, 'manifest.json'))
        }
      })
    },
  )

  it('plan skips routes the manifest validator would reject and doctor does not exit 2 for them', () => {
    const dir = project({
      'app/page.tsx': page,
      'app/a#b/page.tsx': page,
      'app/c?d/page.tsx': page,
      'app/e\\f/page.tsx': page,
    })
    const result = command(['plan'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('Skipped 3 routes')
    expect(result.text).toContain('/a#b')
    expect(result.text).toContain('/c?d')
    const paths = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8')).routes.map(
      (r: { path: string }) => r.path,
    )
    expect(paths).toEqual(['/'])
    expect(command(['doctor'], dir).status).not.toBe(2)
  })

  it('diff reports an undecodable baseline as unreadable and still compares the other tiles', () => {
    const dir = runWith('unreadable', [
      { id: 'unr-bad', file: 'unr-bad.png' },
      { id: 'unr-good', file: 'unr-good.png' },
    ])
    writeFileSync(join(dir, 'unr-bad.png'), image(0))
    writeFileSync(join(dir, 'unr-good.png'), image(9))
    writeFileSync(join(baselines, 'unr-bad.png'), 'this is not a png')
    writeFileSync(join(baselines, 'unr-good.png'), image(9))
    const result = command(['diff', '--run', dir])
    expect(result.status).toBe(1)
    expect(result.text).toMatch(/unr-bad\s+unreadable/)
    expect(result.text).toMatch(/unr-good\s+ok/)
  })
})

describe('subtle changes and identical files', () => {
  const rgb = (r: number, g: number, b: number): Buffer => {
    const png = new PNG({ width: 10, height: 10 })
    for (let i = 0; i < png.data.length; i += 4) {
      png.data[i] = r
      png.data[i + 1] = g
      png.data[i + 2] = b
      png.data[i + 3] = 255
    }
    return PNG.sync.write(png)
  }
  function subtleRun(name: string): string {
    const dir = join(root, `.design-spine/runs/${name}`)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, `${name}.png`), rgb(0x1d, 0x1f, 0x26))
    writeFileSync(join(baselines, `${name}.png`), rgb(0x16, 0x18, 0x1d))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: name, tiles: [{ id: name, file: `${name}.png` }] }),
    )
    return dir
  }
  it('fails on a faint color shift that pixelmatch tolerates', () => {
    const result = command(['diff', '--run', subtleRun('subtle')])
    expect(result.status).toBe(1)
    expect(result.text).toMatch(/subtle\s+1\.00000/)
    expect(result.text).toContain('below the per-pixel tolerance')
  })
  it('reports without failing under --allow-subtle', () => {
    const result = command(['diff', '--run', subtleRun('subtle-allowed'), '--allow-subtle'])
    expect(result.status).toBe(0)
    expect(result.text).toContain('subtle')
  })
  it('fails an allowed color shift when a button also loses its accessible name', () => {
    const name = 'subtle-structure'
    const dir = subtleRun(name)
    const after = '- button'
    writeFileSync(join(baselines, `${name}.aria.yml`), '- button "Pay now"')
    writeFileSync(join(dir, `${name}.aria.yml`), after)
    const ariaHash = createHash('sha256').update(after).digest('hex')
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: name, tiles: [{ id: name, file: `${name}.png`, ariaHash }] }),
    )
    const result = command(['diff', '--run', dir, '--allow-subtle'])
    expect(result.status).toBe(1)
    expect(result.text).toContain('structure-changed')
  })
  it('turns the same shift into CHANGED with --pixel-threshold 0', () => {
    const result = command(['diff', '--run', subtleRun('subtle-zero'), '--pixel-threshold', '0'])
    expect(result.status).toBe(1)
    expect(result.text).toContain('CHANGED')
  })
  it.each(['-0.1', '2', 'x'])('rejects --pixel-threshold %s', (value) => {
    expect(command(['diff', '--run', run, '--pixel-threshold', value]).status).toBe(2)
  })
  it('reports byte-identical files as ok without decoding them', () => {
    const dir = join(root, '.design-spine/runs/identical')
    mkdirSync(dir, { recursive: true })
    // Not a decodable PNG: an identical-bytes shortcut must not need to decode it.
    writeFileSync(join(dir, 'ident.png'), 'same bytes')
    writeFileSync(join(baselines, 'ident.png'), 'same bytes')
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: 'identical', tiles: [{ id: 'ident', file: 'ident.png' }] }),
    )
    const result = command(['diff', '--run', dir])
    expect(result.status).toBe(0)
    expect(result.text).toMatch(/ident\s+ok/)
  })
})

describe('prune', () => {
  function runs(ids: string[]): string {
    const dir = mkdtempSync(join(tmpdir(), 'spine-prune-'))
    for (const id of ids) {
      mkdirSync(join(dir, '.design-spine/runs', id), { recursive: true })
      writeFileSync(
        join(dir, '.design-spine/runs', id, 'run.json'),
        JSON.stringify({ id, tiles: [] }),
      )
      writeFileSync(join(dir, '.design-spine/runs', id, 'a.png'), Buffer.alloc(1024))
    }
    return dir
  }
  const left = (dir: string): string[] => readdirSync(join(dir, '.design-spine/runs')).sort()
  it('keeps the newest runs and whatever latest points at', () => {
    const dir = runs(['2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04'])
    // latest pinned to an old run, as after `review --run` or a manual switch.
    writeFileSync(join(dir, '.design-spine/latest.txt'), '2026-01-01\n')
    mkdirSync(join(dir, '.design-spine/baselines'), { recursive: true })
    writeFileSync(join(dir, '.design-spine/baselines/a.png'), 'kept')
    const dry = command(['prune', '--keep', '2', '--dry-run'], dir)
    expect(dry.status).toBe(0)
    expect(dry.text).toContain('would delete')
    expect(left(dir)).toHaveLength(4)
    const result = command(['prune', '--keep', '2'], dir)
    expect(result.status).toBe(0)
    expect(result.text).toContain('Baselines are untouched')
    expect(existsSync(join(dir, '.design-spine/baselines/a.png'))).toBe(true)
    expect(left(dir)).toEqual(['2026-01-01', '2026-01-03', '2026-01-04'])
  })
  it('rejects a keep count below one', () => {
    expect(command(['prune', '--keep', '0'], runs(['a'])).status).toBe(2)
  })
})

describe('capture --start', () => {
  it('quotes the app output when the start command exits before answering', () => {
    const dir = project({
      'design-spine.json': JSON.stringify({
        baseUrl: 'http://127.0.0.1:1',
        viewports: [390],
        themes: { light: 'light', dark: 'dark', method: 'media' },
        routes: [{ path: '/', states: [{ name: 'ideal' }] }],
      }),
    })
    const result = command(['capture', '--start', 'echo "port in use"; exit 3'], dir)
    expect(result.status).toBe(2)
    expect(result.text).toContain('exited with code 3 before http://127.0.0.1:1/ answered')
    expect(result.text).toContain('port in use')
    expect(existsSync(join(dir, '.design-spine/runs'))).toBe(false)
  })
  it('starts the app, captures and stops it afterwards', async () => {
    const { createServer } = await import('node:net')
    const probe = createServer()
    await new Promise<void>((done) => probe.listen(0, '127.0.0.1', done))
    const address = probe.address()
    if (!address || typeof address === 'string') throw new Error('No address')
    const port = address.port
    await new Promise<void>((done) => probe.close(() => done()))
    const dir = project({
      'design-spine.json': JSON.stringify({
        baseUrl: `http://127.0.0.1:${port}`,
        viewports: [390],
        themes: { light: 'light', dark: 'dark', method: 'media' },
        routes: [{ path: '/', states: [{ name: 'ideal' }] }],
      }),
      'server.ts': `Bun.serve({ hostname: '127.0.0.1', port: ${port}, fetch: () => new Response('<h1>Started</h1>', { headers: { 'content-type': 'text/html' } }) })`,
    })
    const result = spawnSync('bun', [cli, 'capture', '--start', 'bun server.ts'], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, SPINE_CWD: dir },
      timeout: 60000,
    })
    expect(result.status, result.stdout + result.stderr).toBe(0)
    expect(result.stdout).toContain('2 tiles')
    // The app is stopped once capture finishes.
    await new Promise((done) => setTimeout(done, 500))
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow()
  }, 70000)
})

describe('accessibility-tree snapshots', () => {
  function structureRun(name: string, before: string, after: string): string {
    const dir = join(root, `.design-spine/runs/${name}`)
    mkdirSync(dir, { recursive: true })
    const png = image(30)
    writeFileSync(join(dir, `${name}.png`), png)
    writeFileSync(join(baselines, `${name}.png`), png)
    writeFileSync(join(dir, `${name}.aria.yml`), after)
    writeFileSync(join(baselines, `${name}.aria.yml`), before)
    const ariaHash = createHash('sha256').update(after).digest('hex')
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: name, tiles: [{ id: name, file: `${name}.png`, ariaHash }] }),
    )
    return dir
  }
  it('fails when pixels match but the accessible structure changed, and writes the line diff', () => {
    const dir = structureRun('aria-changed', '- button "Pay now"\n', '- button\n')
    const result = command(['diff', '--run', dir])
    expect(result.status).toBe(1)
    expect(result.text).toMatch(/aria-changed\s+structure-changed/)
    expect(readFileSync(join(dir, 'diff/aria-changed.aria.diff'), 'utf8')).toBe(
      '- - button "Pay now"\n+ - button\n',
    )
  })
  it('passes when the structure is the same', () => {
    const dir = structureRun('aria-same', '- button "Pay now"\n', '- button "Pay now"\n')
    expect(command(['diff', '--run', dir]).status).toBe(0)
  })
  it('approve promotes the snapshot with its screenshot, and removes a stale one when absent', () => {
    const dir = structureRun('aria-approve', '- old\n', '- new\n')
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({
        tiles: { 'aria-approve': { decision: 'approve', note: '', updatedAt: '' } },
      }),
    )
    expect(command(['approve', '--run', dir]).status).toBe(0)
    expect(readFileSync(join(baselines, 'aria-approve.aria.yml'), 'utf8')).toBe('- new\n')
    // Recapture without snapshots, approve: the old snapshot must not linger as a baseline.
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({
        id: 'aria-approve',
        tiles: [{ id: 'aria-approve', file: 'aria-approve.png' }],
      }),
    )
    expect(command(['approve', '--run', dir]).status).toBe(0)
    expect(existsSync(join(baselines, 'aria-approve.aria.yml'))).toBe(false)
  })
  it('approve refuses a snapshot edited after capture', () => {
    const dir = structureRun('aria-edited', '- old\n', '- new\n')
    writeFileSync(join(dir, 'aria-edited.aria.yml'), '- tampered\n')
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({
        tiles: { 'aria-edited': { decision: 'approve', note: '', updatedAt: '' } },
      }),
    )
    const result = command(['approve', '--run', dir])
    expect(result.status).toBe(2)
    expect(result.text).toContain('structure snapshot changed after capture')
  })
})

describe('import lost-pixel', () => {
  it('reads lostpixel.config.ts with a type import and writes a capturable manifest', () => {
    const dir = project({
      'lostpixel.config.ts': `import type { CustomProjectConfig } from 'lost-pixel'
export const config: CustomProjectConfig = {
  pageShots: {
    baseUrl: 'http://localhost:4100',
    breakpoints: [390, 1280],
    pages: [{ path: '/', name: 'home' }, { path: '/docs', name: 'docs' }],
  },
}
`,
    })
    const result = command(['import', 'lost-pixel'], dir)
    expect(result.status, result.text).toBe(0)
    expect(result.text).toContain('2 routes, 2 states, widths 390, 1280')
    const manifest = JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8'))
    expect(manifest.baseUrl).toBe('http://localhost:4100')
    expect(command(['doctor'], dir).status).toBe(0)
    expect(command(['import', 'lost-pixel'], dir).status).toBe(2)
  })
  it('reads a CommonJS config and extra pages from a JSON file', () => {
    const dir = project({
      'lostpixel.config.js': `module.exports = { pageShots: { baseUrl: 'http://localhost:4100', pages: [] } }`,
      'pages.json': JSON.stringify([{ path: '/blog', name: 'blog' }]),
    })
    const result = command(['import', 'lost-pixel', '--pages', 'pages.json'], dir)
    expect(result.status, result.text).toBe(0)
    expect(JSON.parse(readFileSync(join(dir, 'design-spine.json'), 'utf8')).routes[0].path).toBe(
      '/blog',
    )
  })
  it('names the missing config and unknown tools', () => {
    expect(command(['import', 'lost-pixel'], project({})).text).toContain(
      'No Lost Pixel config found',
    )
    expect(command(['import', 'percy'], project({})).status).toBe(2)
  })
})

describe('error paths name the file', () => {
  const fresh = (): string => mkdtempSync(join(root, 'errors-'))
  it('capture reports invalid manifest JSON with the manifest path', () => {
    const dir = fresh()
    writeFileSync(join(dir, 'design-spine.json'), '{"baseUrl":')
    const result = command(['capture'], dir)
    expect(result.status).toBe(2)
    expect(result.text).toContain('design-spine.json is not valid JSON')
  })
  it('status fails on a corrupt lint baseline instead of reporting null', () => {
    const dir = fresh()
    mkdirSync(join(dir, '.design-spine'), { recursive: true })
    writeFileSync(join(dir, '.design-spine/lint-baseline.json'), '{')
    const result = command(['status'], dir)
    expect(result.status).toBe(2)
    expect(result.text).toContain('lint-baseline.json')
  })
  it('status fails on a corrupt review instead of reporting no runs', () => {
    const dir = fresh()
    const runDir = join(dir, '.design-spine/runs/r')
    mkdirSync(runDir, { recursive: true })
    writeFileSync(join(runDir, 'run.json'), JSON.stringify({ id: 'r', tiles: [] }))
    writeFileSync(join(runDir, 'review.json'), '{')
    const result = command(['status'], dir)
    expect(result.status).toBe(2)
    expect(result.text).toContain('review.json')
  })
  it('status with no runs still succeeds', () => {
    const result = command(['status'], fresh())
    expect(result.status, result.text).toBe(0)
    expect(JSON.parse(result.text).lastRun).toBe(null)
  })
  it('prints the stack only when SPINE_DEBUG is set', () => {
    const dir = fresh()
    const plain = command(['diff', '--run', 'missing'], dir)
    expect(plain.status).toBe(2)
    expect(plain.text).not.toContain('    at ')
    const debug = command(['diff', '--run', 'missing'], dir, { SPINE_DEBUG: '1' })
    expect(debug.status).toBe(2)
    expect(debug.text).toContain('Run not found')
    expect(debug.text).toContain('    at ')
  })
})

describe('CLI papercuts', () => {
  it('prints the capture concurrency default once', () => {
    const help = command(['capture', '--help']).text
    expect(help).toContain('default: CPU cores, 4 to 8')
    expect(help).not.toMatch(/4 to 8\)\s*\(default: "\d+"\)/)
  })
  it('points to spine review when approve finds nothing approved', () => {
    const dir = join(root, '.design-spine/runs/none-approved')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'na.png'), image(0))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: 'none-approved', tiles: [{ id: 'na', file: 'na.png' }] }),
    )
    const result = command(['approve', '--run', dir])
    expect(result.status).toBe(0)
    expect(result.text).toContain('spine review')
  })
  it('prints one strict gate line per tile', () => {
    const dir = join(root, '.design-spine/runs/grouped')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'grouped.png'), image(0))
    writeFileSync(
      join(dir, 'run.json'),
      JSON.stringify({ id: 'grouped', tiles: [{ id: 'grouped', file: 'grouped.png' }] }),
    )
    const lines = command(['diff', '--run', dir, '--strict'])
      .text.split('\n')
      .filter((line) => line.startsWith('gate: grouped'))
    expect(lines).toHaveLength(1)
    expect(lines[0]?.split(';').length).toBeGreaterThan(1)
  })
})

describe('a run downloaded from a CI artifact', () => {
  // The action uploads `.design-spine/runs/`. A user unzips it into a fresh checkout that has no
  // `latest` pointer, no review.json and no baselines, then reviews and approves by run id.
  const fresh = mkdtempSync(join(root, 'ci-download-'))
  const dir = join(fresh, '.design-spine/runs/2026-12-05T10-00-00')
  mkdirSync(dir, { recursive: true })
  const png = image(40)
  writeFileSync(join(dir, 'home.png'), png)
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({
      id: '2026-12-05T10-00-00',
      tiles: [
        { id: 'home', file: 'home.png', imageHash: createHash('sha256').update(png).digest('hex') },
      ],
      provenance: { platform: 'linux/x64' },
    }),
  )

  it('promotes nothing until a person has approved the tile', () => {
    const result = command(['approve', '--run', '2026-12-05T10-00-00'], fresh)
    expect(result.status).toBe(0)
    expect(result.text).toContain('No approved tiles in this run')
    expect(existsSync(join(fresh, '.design-spine/baselines/home.png'))).toBe(false)
  })

  it('promotes an approved tile by run id and keeps the CI provenance', () => {
    writeFileSync(
      join(dir, 'review.json'),
      JSON.stringify({ tiles: { home: { decision: 'approve', note: '' } } }),
    )
    const result = command(['approve', '--run', '2026-12-05T10-00-00'], fresh)
    expect(result.status).toBe(0)
    expect(readFileSync(join(fresh, '.design-spine/baselines/home.png')).equals(png)).toBe(true)
    const manifest = JSON.parse(
      readFileSync(join(fresh, '.design-spine/baselines/manifest.json'), 'utf8'),
    )
    expect(manifest.tiles.home.run).toBe('2026-12-05T10-00-00')
    expect(manifest.tiles.home.provenance.platform).toBe('linux/x64')
  })
})
