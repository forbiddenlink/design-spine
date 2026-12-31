import { describe, expect, it } from 'vitest'
import { evaluateGate } from '../src/lib/gate.ts'
import { baselineFindings } from '../src/lib/runs.ts'
import type { ReviewFile, RunRecord } from '../src/lib/types.ts'

const run = {
  schemaVersion: 2,
  id: 'test',
  startedAt: '',
  finishedAt: '',
  baseUrl: 'http://localhost',
  tiles: [{ id: 'one', recipeHash: 'a'.repeat(64) }],
  coverage: [{ id: 'one', outcome: 'captured' }],
  provenance: { browser: 'Chromium 1', runtime: 'Bun 1', platform: 'darwin/arm64', policy: {} },
} as RunRecord
const review: ReviewFile = { tiles: { one: { decision: 'approve', note: '', updatedAt: '' } } }

const tile = run.tiles[0]
const provenance = run.provenance
if (!tile || !provenance) throw new Error('Incomplete fixture')

describe('strict release gate', () => {
  it('passes fully covered, approved, unchanged evidence', () => {
    expect(
      evaluateGate(run, review, [{ id: 'one', result: 'ok' }], {
        one: { provenance: run.provenance, recipeHash: 'a'.repeat(64) },
      }),
    ).toEqual([])
  })
  it('refuses legacy evidence with unknown coverage or provenance', () => {
    expect(
      evaluateGate({ ...run, coverage: undefined, provenance: undefined }, review, []),
    ).toContain('Coverage unknown; recapture with this version.')
  })
  it.each(['new', 'CHANGED', 'size-changed', 'no-capture'])('fails %s evidence', (result) => {
    expect(
      evaluateGate(run, review, [{ id: 'one', result }], {
        one: { provenance: run.provenance, recipeHash: 'a'.repeat(64) },
      }).length,
    ).toBeGreaterThan(0)
  })
  it('does not count absent or skipped planned evidence as reviewed', () => {
    const incomplete = {
      ...run,
      coverage: [
        ...(run.coverage ?? []),
        { id: 'missing', outcome: 'captured' },
        { id: 'todo', outcome: 'skipped' },
      ],
    } as RunRecord
    const reasons = evaluateGate(incomplete, review, [{ id: 'one', result: 'ok' }], {
      one: { provenance: run.provenance, recipeHash: 'a'.repeat(64) },
    })
    expect(reasons.some((r) => r.includes('missing'))).toBe(true)
    expect(reasons.some((r) => r.includes('todo'))).toBe(true)
  })
  it('fails pending, rejected, unstable and incompatible evidence', () => {
    expect(
      evaluateGate(run, { tiles: {} }, [{ id: 'one', result: 'ok' }]).some((r) =>
        r.includes('pending'),
      ),
    ).toBe(true)
    expect(
      evaluateGate(
        run,
        { tiles: { one: { decision: 'reject', note: '', updatedAt: '' } } },
        [],
      ).some((r) => r.includes('rejected')),
    ).toBe(true)
    expect(
      evaluateGate({ ...run, tiles: [{ ...tile, stability: 'unstable' }] }, review, []).some((r) =>
        r.includes('unstable'),
      ),
    ).toBe(true)
    expect(
      evaluateGate(run, review, [{ id: 'one', result: 'ok' }], {
        one: { provenance: { ...provenance, browser: 'Other' }, recipeHash: 'a'.repeat(64) },
      }).some((r) => r.includes('incompatible')),
    ).toBe(true)
  })
})

it('refuses filtered coverage, even when the filtered state was unfinished', () => {
  const filtered = {
    ...run,
    coverage: [
      ...(run.coverage ?? []),
      {
        id: 'filtered',
        outcome: 'excluded',
        reason: 'Outside selected routes',
        exclusionSource: 'route-filter',
      },
    ],
  } as RunRecord
  expect(
    evaluateGate(filtered, review, [{ id: 'one', result: 'ok' }], {
      one: { provenance: run.provenance, recipeHash: 'a'.repeat(64) },
    }).some((reason) => reason.includes('filtered')),
  ).toBe(true)
})

it('refuses filtered coverage recorded with the filtered outcome', () => {
  const filtered = {
    ...run,
    coverage: [...(run.coverage ?? []), { id: 'filtered', outcome: 'filtered' }],
  } as RunRecord
  expect(
    evaluateGate(filtered, review, [{ id: 'one', result: 'ok' }], {
      one: { provenance: run.provenance, recipeHash: 'a'.repeat(64) },
    }).some((reason) => reason.includes('incomplete coverage (filtered)')),
  ).toBe(true)
})

it('does not require identical runtime versions between capture and baseline', () => {
  const reasons = evaluateGate(run, review, [{ id: 'one', result: 'ok' }], {
    one: {
      provenance: { ...provenance, runtime: 'Bun 9.9.9' },
      recipeHash: 'a'.repeat(64),
    },
  })
  expect(reasons.some((r) => r.includes('incompatible'))).toBe(false)
})

it('refuses different recipes even with unchanged pixels and matching environment', () => {
  expect(
    evaluateGate(run, review, [{ id: 'one', result: 'ok' }], {
      one: { provenance, recipeHash: 'b'.repeat(64) },
    }).some((reason) => reason.includes('capture recipe')),
  ).toBe(true)
})

describe('approval carried by an identical baseline', () => {
  const hash = 'b'.repeat(64)
  const same = { ...run, tiles: [{ ...tile, imageHash: hash }] } as RunRecord
  const baselineFor = (imageHash: string) => ({
    one: { provenance: run.provenance, recipeHash: 'a'.repeat(64), imageHash },
  })
  it('does not ask again for a capture byte-identical to the approved baseline', () => {
    expect(
      evaluateGate(same, { tiles: {} }, [{ id: 'one', result: 'ok' }], baselineFor(hash)),
    ).toEqual([])
  })
  it('still requires review when the bytes differ, even within the threshold', () => {
    expect(
      evaluateGate(same, { tiles: {} }, [{ id: 'one', result: 'ok' }], baselineFor('c'.repeat(64))),
    ).toContain('one: pending review')
  })
  it('keeps an explicit rejection', () => {
    expect(
      evaluateGate(
        same,
        { tiles: { one: { decision: 'reject', note: '', updatedAt: '' } } },
        [{ id: 'one', result: 'ok' }],
        baselineFor(hash),
      ),
    ).toContain('one: rejected')
  })
  it('does not carry an approval when the identical capture now has findings', () => {
    // Pixels can stay byte-identical while the page starts logging errors or returning 500s.
    for (const finding of [
      { consoleErrors: ['TypeError: x is undefined'] },
      { pageErrors: ['boom'] },
      { status: 500 },
      { requestErrors: [{ url: 'http://localhost/api', status: 503 }] },
    ]) {
      const flagged = { ...run, tiles: [{ ...tile, imageHash: hash, ...finding }] } as RunRecord
      expect(
        evaluateGate(flagged, { tiles: {} }, [{ id: 'one', result: 'ok' }], baselineFor(hash)),
      ).toContain('one: pending review')
    }
  })
  it('carries an approval when the findings match those accepted with the baseline', () => {
    const flagged = {
      ...run,
      tiles: [{ ...tile, imageHash: hash, consoleErrors: ['vendor noise'] }],
    } as RunRecord
    const known = { ...tile, consoleErrors: ['vendor noise'] }
    const accepted = { one: { ...baselineFor(hash).one, findings: baselineFindings(known) } }
    expect(evaluateGate(flagged, { tiles: {} }, [{ id: 'one', result: 'ok' }], accepted)).toEqual(
      [],
    )
    const different = {
      ...run,
      tiles: [{ ...tile, imageHash: hash, consoleErrors: ['checkout failed'] }],
    }
    expect(
      evaluateGate(different, { tiles: {} }, [{ id: 'one', result: 'ok' }], accepted),
    ).toContain('one: pending review')
    const more = {
      ...run,
      tiles: [{ ...tile, imageHash: hash, consoleErrors: ['vendor noise', 'new error'] }],
    } as RunRecord
    expect(evaluateGate(more, { tiles: {} }, [{ id: 'one', result: 'ok' }], accepted)).toContain(
      'one: pending review',
    )
  })
  it('accepts an explicit approval of a flagged capture', () => {
    const flagged = {
      ...run,
      tiles: [{ ...tile, imageHash: hash, consoleErrors: ['known third-party noise'] }],
    } as RunRecord
    expect(
      evaluateGate(
        flagged,
        { tiles: { one: { decision: 'approve', note: 'vendor noise', updatedAt: '' } } },
        [{ id: 'one', result: 'ok' }],
        baselineFor(hash),
      ),
    ).toEqual([])
  })
  it('never carries an approval for a tile without a recorded hash', () => {
    expect(
      evaluateGate(run, { tiles: {} }, [{ id: 'one', result: 'ok' }], baselineFor(hash)),
    ).toContain('one: pending review')
  })
})

describe('engine versions in the strict gate', () => {
  const firefoxTile = { ...tile, browser: 'firefox' as const }
  const reasons = (now: object, before: object) =>
    evaluateGate(
      { ...run, tiles: [firefoxTile], provenance: { ...provenance, ...now } },
      review,
      [{ id: 'one', result: 'ok' }],
      { one: { provenance: { ...provenance, ...before }, recipeHash: 'a'.repeat(64) } },
    )
  const both = { browser: '140', engines: { chromium: '140', firefox: '142' } }

  it('passes the same Firefox after the browser selection changed', () => {
    expect(reasons({ browser: '142', engines: { firefox: '142' } }, both)).toEqual([])
  })
  it('ignores an upgrade of another engine', () => {
    const upgraded = { browser: '141', engines: { chromium: '141', firefox: '142' } }
    expect(reasons(upgraded, both)).toEqual([])
  })
  it('still fails a different or unrecorded Firefox', () => {
    expect(reasons({ browser: '143', engines: { firefox: '143' } }, both)).toHaveLength(1)
    expect(reasons({ browser: '142', engines: { firefox: '142' } }, {})).toHaveLength(1)
  })
})
