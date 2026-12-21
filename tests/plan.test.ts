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
