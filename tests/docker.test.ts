import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  bindMount,
  DOCKER_BUN_VERSION,
  dockerfileText,
  dockerRunArgv,
  imageTag,
  innerCaptureArgs,
  installedPlaywrightVersion,
  locateCli,
  manifestInRoot,
  outputDir,
  rewriteBaseForDocker,
  staleContainers,
  supersededImages,
} from '../src/lib/docker'
import { sha256 } from '../src/lib/hash.ts'

describe('docker image', () => {
  it('tags by playwright version, bun version and the Dockerfile itself', () => {
    const recipe = sha256(dockerfileText('1.63.0')).slice(0, 12)
    expect(imageTag('1.63.0')).toBe(
      `design-spine-capture:1.63.0-bun${DOCKER_BUN_VERSION}-${recipe}`,
    )
    // A Dockerfile change must produce a new tag, or users keep the image they already built.
    expect(imageTag('1.63.0', '1.3.12')).not.toBe(imageTag('1.63.0'))
  })
  it('builds from the matching playwright image and copies bun in', () => {
    expect(dockerfileText('1.63.0', '1.3.13')).toBe(
      'FROM mcr.microsoft.com/playwright:v1.63.0-noble\nCOPY --from=oven/bun:1.3.13 /usr/local/bin/bun /usr/local/bin/bun\n',
    )
  })
  it('pins the same bun as package.json engines and action.yml', () => {
    const engines = JSON.parse(readFileSync('package.json', 'utf8')).engines.bun
    expect(engines).toBe(`>=${DOCKER_BUN_VERSION}`)
    expect(readFileSync('action.yml', 'utf8')).toContain(`bun-version: ${DOCKER_BUN_VERSION}`)
    expect(readFileSync('.github/workflows/ci.yml', 'utf8')).toContain(
      `bun-version: ${DOCKER_BUN_VERSION}`,
    )
  })
  // A per-platform dependency bot can bump one bundled binary and leave the rest, so macOS
  // users would run a Bun that CI never tested.
  it('bundles the same bun on every platform', () => {
    const optional: Record<string, string> = JSON.parse(
      readFileSync('package.json', 'utf8'),
    ).optionalDependencies
    const bundled = Object.entries(optional).filter(([name]) => name.startsWith('@oven/bun-'))
    expect(bundled.length).toBeGreaterThan(0)
    for (const [name, version] of bundled)
      expect([name, version]).toEqual([name, DOCKER_BUN_VERSION])
  })
  // Types ahead of the runtime let code compile against Bun APIs that 1.3 users do not have.
  it('types against the bundled bun', () => {
    const dev = JSON.parse(readFileSync('package.json', 'utf8')).devDependencies
    expect(dev['@types/bun']).toBe(DOCKER_BUN_VERSION)
  })
  it('reads the installed playwright version', () => {
    expect(installedPlaywrightVersion()).toMatch(/^\d+\.\d+\.\d+/)
  })
})

describe('rewriteBaseForDocker', () => {
  it.each([
    ['http://localhost:3000', 'http://host.docker.internal:3000'],
    ['http://127.0.0.1:4010/', 'http://host.docker.internal:4010/'],
    ['https://localhost/app?x=1', 'https://host.docker.internal/app?x=1'],
    ['http://[::1]:8080', 'http://host.docker.internal:8080'],
  ])('%s -> %s', (from, to) => expect(rewriteBaseForDocker(from)).toBe(to))
  it('leaves other hosts alone', () => {
    expect(rewriteBaseForDocker('https://staging.example.com')).toBe('https://staging.example.com')
    expect(rewriteBaseForDocker('http://localhost.example.com:3000')).toBe(
      'http://localhost.example.com:3000',
    )
  })
})

describe('cli location', () => {
  it('uses a path under /work when the cli is inside the project', () => {
    expect(
      locateCli('/p', '/p/node_modules/design-spine/src/cli.ts', '/p/node_modules/design-spine'),
    ).toEqual({ mounts: [], path: '/work/node_modules/design-spine/src/cli.ts' })
  })
  it('mounts the package read-only when the cli is outside the project', () => {
    expect(locateCli('/p', '/dev/design-spine/src/cli.ts', '/dev/design-spine')).toEqual({
      mounts: ['--mount', 'type=bind,source=/dev/design-spine,target=/spine,readonly'],
      path: '/spine/src/cli.ts',
    })
  })
  it('does not treat a sibling with a shared prefix as inside the root', () => {
    expect(locateCli('/p', '/p-other/src/cli.ts', '/p-other').path).toBe('/spine/src/cli.ts')
  })
})

describe('run argv', () => {
  const inner = innerCaptureArgs({
    manifest: 'design-spine.json',
    base: 'http://host.docker.internal:4010',
    concurrency: '3',
  })
  it('forwards only supplied options', () => {
    expect(inner).toEqual([
      'capture',
      '--manifest',
      'design-spine.json',
      '--base',
      'http://host.docker.internal:4010',
      '--concurrency',
      '3',
    ])
    expect(
      innerCaptureArgs({ manifest: 'm.json', base: 'b', routes: '/a,/b', concurrency: '1' }),
    ).toContain('/a,/b')
    const sharded = innerCaptureArgs({
      manifest: 'm.json',
      base: 'b',
      shard: '2/3',
      concurrency: '1',
    })
    expect(sharded.slice(sharded.indexOf('--shard'), sharded.indexOf('--shard') + 2)).toEqual([
      '--shard',
      '2/3',
    ])
    expect(inner).not.toContain('--browser')
    const browsers = innerCaptureArgs({
      manifest: 'm.json',
      base: 'b',
      browser: 'chromium,firefox',
      concurrency: '1',
    })
    expect(
      browsers.slice(browsers.indexOf('--browser'), browsers.indexOf('--browser') + 2),
    ).toEqual(['--browser', 'chromium,firefox'])
  })
  it('runs amd64 with the host mapping, env passthrough and the cli path', () => {
    const argv = dockerRunArgv({
      image: 'img:1',
      root: '/p',
      cli: { mounts: bindMount('/d', '/spine', true), path: '/spine/src/cli.ts' },
      name: 'design-spine-capture-1',
      recordedBase: 'http://localhost:4010',
      inner,
    })
    expect(argv.slice(0, 5)).toEqual(['run', '--rm', '--platform', 'linux/amd64', '--init'])
    // A compromised browser gets no host IPC, no capabilities and no setuid escalation.
    expect(argv).not.toContain('--ipc=host')
    expect(argv).toContain('--shm-size=1g')
    expect(argv).toContain('--cap-drop=ALL')
    expect(argv).toContain('--security-opt=no-new-privileges')
    expect(argv).toContain('--add-host=host.docker.internal:host-gateway')
    expect(argv).toContain('SPINE_CWD=/work')
    expect(argv).toContain('PLAYWRIGHT_BROWSERS_PATH=/ms-playwright')
    expect(argv).toContain('SPINE_RECORDED_BASE_URL=http://localhost:4010')
    expect(argv.join(' ')).toContain(
      '--mount type=bind,source=/p,target=/work,readonly --mount type=bind,source=/p/.design-spine,target=/work/.design-spine --mount type=bind,source=/d,target=/spine,readonly -w /work',
    )
    expect(argv.join(' ')).toContain('--name design-spine-capture-1')
    expect(argv).toContain(`design-spine.pid=${process.pid}`)
    expect(argv).toContain(`design-spine.host=${hostname()}`)
    expect(argv.slice(argv.indexOf('img:1'))).toEqual([
      'img:1',
      'bun',
      '/spine/src/cli.ts',
      ...inner,
    ])
    expect(argv).not.toContain('--user')
  })
  it('shares the host network on Linux so a localhost-only app is reachable', () => {
    const argv = dockerRunArgv({
      image: 'i',
      root: '/p',
      cli: { mounts: [], path: '/work/x' },
      name: 'n',
      recordedBase: 'b',
      inner,
      hostNetwork: true,
    })
    expect(argv.join(' ')).toContain('--network host')
    expect(argv).not.toContain('--add-host=host.docker.internal:host-gateway')
  })
  it('passes the host root so the CLI can print host paths', () => {
    const argv = dockerRunArgv({
      image: 'i',
      root: '/p',
      cli: { mounts: [], path: '/work/x' },
      name: 'n',
      recordedBase: 'b',
      inner,
    })
    expect(argv).toContain('SPINE_HOST_ROOT=/p')
  })
  it('keeps file ownership with the caller on Linux hosts', () => {
    const argv = dockerRunArgv({
      image: 'i',
      root: '/p',
      cli: { mounts: [], path: '/work/x' },
      name: 'n',
      recordedBase: 'b',
      inner,
      user: { uid: 1000, gid: 1001 },
    })
    expect(argv).toContain('1000:1001')
    expect(argv).toContain('HOME=/tmp')
  })
})

describe('manifestInRoot', () => {
  it('returns a root-relative posix path', () => {
    expect(manifestInRoot('/p', 'design-spine.json')).toBe('design-spine.json')
    expect(manifestInRoot('/p', '/p/conf/m.json')).toBe('conf/m.json')
  })
  it('rejects a manifest outside the root', () => {
    expect(() => manifestInRoot('/p', '../m.json')).toThrow('inside the project root')
  })
})

describe('render determinism', () => {
  // The capture image is tagged by the installed Playwright version. A caret range let the
  // Action's global install resolve 1.65 while project lockfiles had 1.63, so CI and a local
  // `--docker` capture could use different Chromium builds against the same baselines.
  it('pins playwright to an exact version', () => {
    const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
    expect(pkg.dependencies.playwright).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe('bindMount', () => {
  it('keeps a colon in the host path, which -v would split on', () => {
    expect(bindMount('/Users/a/my:app', '/work')).toEqual([
      '--mount',
      'type=bind,source=/Users/a/my:app,target=/work',
    ])
  })
  it('quotes a source with a comma or quote so the CSV value stays one field', () => {
    expect(bindMount('/x/a,b"c', '/work', true)[1]).toBe(
      'type=bind,"source=/x/a,b""c",target=/work,readonly',
    )
  })
})

describe('staleContainers', () => {
  const host = 'this-host'
  it('returns containers from this host whose spine process is gone', () => {
    const alive = (pid: number): boolean => pid === 10
    expect(
      staleContainers(
        `design-spine-capture-10-1\t10\t${host}\ndesign-spine-capture-20-1\t20\t${host}\n\n`,
        alive,
        host,
      ),
    ).toEqual(['design-spine-capture-20-1'])
  })
  it('leaves containers from another host alone even when the pid looks dead', () => {
    expect(staleContainers('c-1\t20\tother-host', () => false, host)).toEqual([])
  })
  it('leaves containers without a host label alone', () => {
    expect(staleContainers('c-1\t20\t', () => false, host)).toEqual([])
    expect(staleContainers('c-1\t20', () => false, host)).toEqual([])
  })
  it('ignores rows without a numeric pid', () => {
    expect(staleContainers(`other\t\t${host}\nx\tabc\t${host}`, () => false, host)).toEqual([])
  })
})

describe('writable output mount', () => {
  const project = (): string => realpathSync(mkdtempSync(join(tmpdir(), 'spine-out-')))
  it('creates the output directory when it is missing', () => {
    const root = project()
    expect(outputDir(root)).toBe(join(root, '.design-spine'))
    rmSync(root, { recursive: true, force: true })
  })
  it('refuses a symlinked output directory, which would mount its host target writable', () => {
    const root = project()
    const elsewhere = project()
    symlinkSync(elsewhere, join(root, '.design-spine'))
    expect(() => outputDir(root)).toThrow('must be a plain directory')
    for (const dir of [root, elsewhere]) rmSync(dir, { recursive: true, force: true })
  })
  it('refuses a file in place of the output directory', () => {
    const root = project()
    writeFileSync(join(root, '.design-spine'), '')
    expect(() => outputDir(root)).toThrow()
    rmSync(root, { recursive: true, force: true })
  })
  it('accepts an existing plain directory', () => {
    const root = project()
    mkdirSync(join(root, '.design-spine'))
    expect(outputDir(root)).toBe(join(root, '.design-spine'))
    rmSync(root, { recursive: true, force: true })
  })
})

describe('superseded images', () => {
  it('lists older recipes for the same versions, not other versions or the current tag', () => {
    const current = imageTag('1.63.0')
    const rows = [
      current.split(':')[1],
      `1.63.0-bun${DOCKER_BUN_VERSION}`,
      `1.63.0-bun${DOCKER_BUN_VERSION}-0123456789ab`,
      `1.62.0-bun${DOCKER_BUN_VERSION}-0123456789ab`,
      `1.63.0-bun${DOCKER_BUN_VERSION}-custom`,
      '',
    ].join('\n')
    expect(supersededImages(rows, current)).toEqual([
      `design-spine-capture:1.63.0-bun${DOCKER_BUN_VERSION}`,
      `design-spine-capture:1.63.0-bun${DOCKER_BUN_VERSION}-0123456789ab`,
    ])
  })
})
