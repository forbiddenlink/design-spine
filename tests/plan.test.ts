import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { baseUrlProblem } from '../src/commands/plan.ts'

describe('baseUrlProblem', () => {
  const base = 'https://example.test'
  it('accepts any status below 400', async () => {
    expect(await baseUrlProblem(base, async () => ({ status: 200 }))).toBeUndefined()
    expect(await baseUrlProblem(base, async () => ({ status: 307 }))).toBeUndefined()
  })
  it('names the HTTP status of a dead deployment', async () => {
    expect(await baseUrlProblem(base, async () => ({ status: 404 }))).toBe(
      'https://example.test answered HTTP 404',
    )
  })
  it('names the network error code when the host does not answer', async () => {
    const dns = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })
    expect(
      await baseUrlProblem(base, async () => {
        throw dns
      }),
    ).toBe('https://example.test did not answer (ENOTFOUND)')
  })
})

describe('plan --static-only with only dynamic routes', () => {
  it('fails and leaves an existing manifest alone', () => {
    const root = mkdtempSync(join(tmpdir(), 'spine-plan-'))
    try {
      mkdirSync(join(root, 'app', '[id]'), { recursive: true })
      writeFileSync(join(root, 'app', '[id]', 'page.tsx'), '')
      writeFileSync(join(root, 'design-spine.json'), 'keep me')
      const result = spawnSync(
        'bun',
        [resolve('src/cli.ts'), 'plan', '--static-only', '--force', '--base', 'http://127.0.0.1:1'],
        { cwd: root, env: { ...process.env, SPINE_CWD: root }, encoding: 'utf8' },
      )
      expect(result.status).not.toBe(0)
      expect(`${result.stdout}${result.stderr}`).toContain('--static-only')
      expect(readFileSync(join(root, 'design-spine.json'), 'utf8')).toBe('keep me')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
