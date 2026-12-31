import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildSummary } from '../src/lib/summary.ts'

/** The `run: |` body of one composite step, dedented. */
function stepScript(name: string): string {
  const lines = readFileSync('action.yml', 'utf8').split('\n')
  const start = lines.findIndex((line) => line.trim() === `- name: ${name}`)
  if (start < 0) throw new Error(`No step named ${name}`)
  const run = lines.findIndex((line, i) => i > start && line.trim() === 'run: |')
  const body: string[] = []
  for (const line of lines.slice(run + 1)) {
    if (line.trim() && !line.startsWith('        ')) break
    body.push(line.slice(8))
  }
  return body.join('\n')
}

const root = mkdtempSync(join(tmpdir(), 'spine-action-'))
afterAll(() => rmSync(root, { recursive: true, force: true }))

describe('action summary for a run that did not finish', () => {
  const script = stepScript('Summarize a run that did not finish')
  const run = (summary: string, env: Record<string, string>) =>
    spawnSync('bash', ['-e', '-c', script], {
      env: { ...process.env, SPINE_SUMMARY: summary, ...env },
      encoding: 'utf8',
    })

  it('writes a failing summary with the comment marker when capture failed', () => {
    const summary = join(root, 'capture.md')
    const result = run(summary, { CAPTURE_OUTCOME: 'failure', DIFF_OUTCOME: 'skipped' })
    expect(result.status).toBe(0)
    const text = readFileSync(summary, 'utf8')
    expect(text.startsWith('<!-- design-spine -->\n## Design Spine: failed\n')).toBe(true)
    expect(text).toContain('The `Capture` step did not finish (capture: failure, compare: skipped)')
  })

  it('isolates two invocations in the same runner temp directory', () => {
    const initialize = (): string => {
      const output = join(root, 'step-output')
      writeFileSync(output, '')
      const result = spawnSync('bash', ['-e', '-c', stepScript('Prepare summary')], {
        env: { ...process.env, RUNNER_TEMP: root, GITHUB_OUTPUT: output },
        encoding: 'utf8',
      })
      expect(result.status, result.stderr).toBe(0)
      const match = /^path=(.+)$/m.exec(readFileSync(output, 'utf8'))
      if (!match?.[1]) throw new Error('Missing summary path')
      return match[1]
    }
    const first = initialize()
    writeFileSync(first, '## Design Spine: passed')
    const second = initialize()
    expect(run(second, { CAPTURE_OUTCOME: 'failure', DIFF_OUTCOME: 'skipped' }).status).toBe(0)
    expect(readFileSync(second, 'utf8')).toContain('## Design Spine: failed')
    expect(readFileSync(first, 'utf8')).toBe('## Design Spine: passed')
  })

  it('names the compare step when capture succeeded but compare wrote nothing', () => {
    const summary = join(root, 'compare.md')
    run(summary, { CAPTURE_OUTCOME: 'success', DIFF_OUTCOME: 'failure' })
    expect(readFileSync(summary, 'utf8')).toContain('The `Compare with approved baselines` step')
  })

  it('leaves a summary written by spine diff untouched', () => {
    const summary = join(root, 'done.md')
    writeFileSync(summary, '<!-- design-spine -->\n## Design Spine: passed\n')
    expect(run(summary, { CAPTURE_OUTCOME: 'success', DIFF_OUTCOME: 'success' }).status).toBe(0)
    expect(readFileSync(summary, 'utf8')).toBe('<!-- design-spine -->\n## Design Spine: passed\n')
  })
})

describe('action artifact names', () => {
  const yml = readFileSync('action.yml', 'utf8')
  const suffix = ['${{ inputs.name-suffix', "format('-{0}', inputs.name-suffix) || '' }}"].join(
    ' && ',
  )

  it('declares an optional name-suffix input that defaults to empty', () => {
    expect(yml).toMatch(/\n {2}name-suffix:\n(?: {4}.*\n)*? {4}required: false\n {4}default: ""\n/)
  })

  it('appends the suffix only when set, to both uploads and the summary link', () => {
    expect(yml).toContain(`name: design-spine-run${suffix}\n`)
    expect(yml).toContain(`/design-spine-report${suffix}.html\n`)
    expect(yml).toContain(`SPINE_REPORT_ARTIFACT: design-spine-report${suffix}.html\n`)
    expect(yml).not.toMatch(/name: design-spine-(run|report)\n/)
  })
})

it('passes --report-artifact only with a suffix, so an older pinned CLI keeps working', () => {
  const yml = readFileSync('action.yml', 'utf8')
  expect(yml).toContain('if [ -n "$SPINE_NAME_SUFFIX" ]; then args+=(--report-artifact')
  expect(yml).not.toMatch(/args=\([^)]*--report-artifact/)
})

describe('action report link', () => {
  const link = (text: string): string => {
    const summary = join(mkdtempSync(join(root, 'link-')), 'summary.md')
    writeFileSync(summary, text)
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', stepScript('Link the report')], {
      env: { ...process.env, SPINE_SUMMARY: summary, REPORT_URL: 'https://example.com/a/1' },
      encoding: 'utf8',
    })
    expect(result.status).toBe(0)
    return readFileSync(summary, 'utf8')
  }

  it('replaces the download line with a link that opens the report', () => {
    const out = link(
      buildSummary({ threshold: 0.002, policy: 'pixels', gateReasons: [], failed: 0, rows: [] }),
    )
    expect(out).toContain('[Open the full report with screenshots](https://example.com/a/1)')
    expect(out).not.toContain('download the')
    expect(out).toContain('<!-- design-spine -->')
  })

  it('adds the link to a summary that has no download line', () => {
    expect(link('## Design Spine: captured\n')).toBe(
      '## Design Spine: captured\n\n[Open the full report with screenshots](https://example.com/a/1)\n',
    )
  })

  it('links before the summary is published and the comment is posted', () => {
    const yml = readFileSync('action.yml', 'utf8')
    const at = (name: string) => yml.indexOf(`- name: ${name}\n`)
    expect(at('Upload report')).toBeLessThan(at('Link the report'))
    expect(at('Link the report')).toBeLessThan(at('Publish job summary'))
    expect(at('Publish job summary')).toBeLessThan(at('Comment on pull request'))
  })
})

describe('action capture-only mode', () => {
  const yml = readFileSync('action.yml', 'utf8')
  const stepBlock = (name: string): string => {
    const lines = yml.split('\n')
    const start = lines.findIndex((line) => line.trim() === `- name: ${name}`)
    if (start < 0) throw new Error(`No step named ${name}`)
    const end = lines.findIndex((line, i) => i > start && /^ {4}- /.test(line))
    return lines.slice(start, end < 0 ? undefined : end).join('\n')
  }

  it('declares a capture-only input that defaults to false', () => {
    expect(yml).toMatch(/\n {2}capture-only:\n(?: {4}.*\n)*? {4}default: "false"\n/)
  })

  it('skips the comparison, the commit status and the pull request comment', () => {
    expect(stepBlock('Compare with approved baselines')).toContain("inputs.capture-only != 'true'")
    expect(stepBlock('Set commit status')).toContain("inputs.capture-only != 'true'")
    expect(stepBlock('Comment on pull request')).toContain("inputs.capture-only != 'true'")
  })

  it('still uploads the captures and the report', () => {
    expect(stepBlock('Upload captures')).not.toContain('capture-only')
    expect(stepBlock('Upload report')).not.toContain('capture-only')
  })

  describe('summary', () => {
    const script = stepScript('Summarize capture-only run')
    const summarize = (latest: string | null, suffix = '') => {
      const dir = mkdtempSync(join(root, 'capture-only-'))
      mkdirSync(join(dir, '.design-spine'), { recursive: true })
      if (latest !== null) writeFileSync(join(dir, '.design-spine', 'latest.txt'), `${latest}\n`)
      const summary = join(dir, 'summary.md')
      const result = spawnSync('bash', ['-e', '-c', script], {
        cwd: dir,
        env: { ...process.env, SPINE_SUMMARY: summary, SPINE_NAME_SUFFIX: suffix },
        encoding: 'utf8',
      })
      expect(result.status, result.stderr).toBe(0)
      return readFileSync(summary, 'utf8')
    }

    it('names the run, the artifact and the human review commands', () => {
      const text = summarize('2026-12-05T10-00-00')
      expect(text).toContain('Design Spine: captured')
      expect(text).toContain('`design-spine-run`')
      expect(text).toContain('spine review --run 2026-12-05T10-00-00')
      expect(text).toContain('spine approve --run 2026-12-05T10-00-00')
      expect(text).toContain('No screen is approved')
    })

    it('names the suffixed artifact', () => {
      expect(summarize('r1', 'web')).toContain('`design-spine-run-web`')
    })

    it('does not invent a run id when none was written', () => {
      expect(summarize(null)).toContain('spine review --run <id>')
    })
  })
})

describe('action install step browser input', () => {
  const script = stepScript('Install Design Spine and browsers')
  const fake = mkdtempSync(join(tmpdir(), 'spine-action-install-'))
  afterAll(() => rmSync(fake, { recursive: true, force: true }))
  const bin = join(fake, 'bin')
  const pwDir = join(fake, 'global', 'design-spine', 'node_modules', '.bin')
  mkdirSync(bin, { recursive: true })
  mkdirSync(pwDir, { recursive: true })
  const log = join(fake, 'calls.log')
  writeFileSync(
    join(bin, 'npm'),
    `#!/bin/sh\nif [ "$1" = root ]; then echo "${join(fake, 'global')}"; else echo "npm $*" >> "${log}"; fi\n`,
    { mode: 0o755 },
  )
  writeFileSync(
    join(pwDir, 'playwright'),
    `#!/bin/sh\nfor a in "$@"; do echo "pw [$a]" >> "${log}"; done\n`,
    {
      mode: 0o755,
    },
  )
  const run = (browser: string, dir = fake) => {
    rmSync(log, { force: true })
    const result = spawnSync('bash', ['-e', '-c', script], {
      env: {
        ...process.env,
        SPINE_DIR: dir,
        PATH: `${bin}:${process.env.PATH}`,
        SPINE_VERSION: '0.9.0',
        SPINE_DOCKER: 'false',
        SPINE_BROWSER: browser,
      },
      encoding: 'utf8',
    })
    let calls = ''
    try {
      calls = readFileSync(log, 'utf8')
    } catch {}
    return { result, calls }
  }

  it('installs each listed engine as its own argument', () => {
    const { result, calls } = run('firefox,webkit')
    expect(result.status).toBe(0)
    expect(calls).toContain('pw [--with-deps]\npw [firefox]\npw [webkit]\n')
  })

  const project = (manifest: string): string => {
    const dir = mkdtempSync(join(root, 'manifest-'))
    writeFileSync(join(dir, 'design-spine.json'), manifest)
    return dir
  }

  it('installs the engines the manifest names when the input is empty', () => {
    const dir = project(JSON.stringify({ browsers: ['firefox', 'webkit'] }))
    const { result, calls } = run('', dir)
    expect(result.status).toBe(0)
    expect(calls).toContain('pw [--with-deps]\npw [firefox]\npw [webkit]\n')
  })

  it('installs Chromium when the manifest names no engines or cannot be read', () => {
    for (const dir of [project('{}'), project('not json'), join(root, 'missing')])
      expect(run('', dir).calls).toContain('pw [--with-deps]\npw [chromium]\n')
  })

  it('rejects an unknown engine in the manifest before installing browsers', () => {
    const { result, calls } = run('', project(JSON.stringify({ browsers: ['chromium', '--x'] })))
    expect(result.status).toBe(2)
    expect(calls).not.toContain('pw [')
  })

  it('rejects a browser value that is not an engine list before installing anything', () => {
    const { result, calls } = run('chromium *')
    expect(result.status).toBe(2)
    expect(result.stdout).toContain('::error::browser must be')
    expect(calls).toBe('')
  })
})

describe('action summary for a capture-only run', () => {
  const summarize = (prepare: (spineDir: string) => void): string => {
    const cwd = mkdtempSync(join(root, 'capture-only-'))
    mkdirSync(join(cwd, '.design-spine', 'runs', 'run-1'), { recursive: true })
    prepare(join(cwd, '.design-spine'))
    const summary = join(cwd, 'summary.md')
    const result = spawnSync(
      'bash',
      ['-eo', 'pipefail', '-c', stepScript('Summarize capture-only run')],
      {
        cwd,
        env: { ...process.env, SPINE_SUMMARY: summary, SPINE_NAME_SUFFIX: '' },
        encoding: 'utf8',
      },
    )
    expect(result.status, result.stderr).toBe(0)
    return readFileSync(summary, 'utf8')
  }

  it('names the run from the symlink that capture writes', () => {
    const text = summarize((dir) => symlinkSync(join('runs', 'run-1'), join(dir, 'latest')))
    expect(text).toContain('spine review --run run-1\nspine approve --run run-1')
  })
  it('names the run from latest.txt where symlinks do not work', () => {
    const text = summarize((dir) => writeFileSync(join(dir, 'latest.txt'), 'run-1\n'))
    expect(text).toContain('spine review --run run-1\nspine approve --run run-1')
  })
  it('explains where to find the run when neither exists', () => {
    expect(summarize(() => {})).toContain('spine review --run <id>')
  })
})

describe('action comparison arguments', () => {
  const args = (maxRegion: string): string => {
    const log = join(mkdtempSync(join(root, 'compare-')), 'args')
    const result = spawnSync(
      'bash',
      [
        '-e',
        '-c',
        `spine() { printf '%s ' "$@" > "$LOG"; }\n${stepScript('Compare with approved baselines')}`,
      ],
      {
        env: { ...process.env, LOG: log, SPINE_SUMMARY: 's.md', SPINE_MAX_REGION: maxRegion },
        encoding: 'utf8',
      },
    )
    expect(result.status, result.stderr).toBe(0)
    return readFileSync(log, 'utf8')
  }
  it('passes max-region only when set, because an older pinned CLI may reject it', () => {
    expect(args('')).not.toContain('--max-region')
    expect(args('0')).toContain('--max-region 0')
  })
})
