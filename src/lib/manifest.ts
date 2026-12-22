import { existsSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { sha256 } from './hash.ts'
import { BROWSERS, type BrowserName } from './names.ts'
import { type Manifest, STRESS_KINDS, type StressKind } from './types.ts'

type ObjectValue = Record<string, unknown>

/** Phone and desktop widths, the pair `spine plan` writes. */
export const DEFAULT_VIEWPORTS: readonly number[] = [390, 1280]
/** Follow the OS colour scheme: the one theme method that needs no app-specific key. */
export const DEFAULT_THEMES = { light: 'light', dark: 'dark', method: 'media' } as const
function object(value: unknown, path: string, keys: string[]): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`manifest ${path}: expected an object`)
  }
  const obj = value as ObjectValue
  for (const key of Object.keys(obj)) {
    if (keys.includes(key)) continue
    const near = nearestKey(key, keys)
    const hint = near ? `Did you mean "${near}"?` : `Valid options: ${keys.join(', ')}`
    throw new Error(`manifest ${path ? `${path}.` : ''}${key}: unknown option. ${hint}`)
  }
  return obj
}
/** The valid key a typo most likely meant: same letters in another case, or at most two edits away. */
function nearestKey(key: string, keys: string[]): string | undefined {
  const lower = key.toLowerCase()
  const caseMatch = keys.find((k) => k.toLowerCase() === lower)
  if (caseMatch) return caseMatch
  let best: { key: string; d: number } | undefined
  for (const k of keys) {
    const d = editDistance(lower, k.toLowerCase())
    if (d <= 2 && d < key.length && (!best || d < best.d)) best = { key: k, d }
  }
  return best?.key
}
function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      const swap = (prev[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)
      cur[j] = Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, swap)
    }
    prev = cur
  }
  return prev[b.length] ?? 0
}
function string(value: unknown, path: string): asserts value is string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`manifest ${path}: expected a non-empty string`)
  }
}
function integer(value: unknown, path: string, min: number, max: number): void {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new Error(`manifest ${path}: expected an integer ${min}–${max}`)
  }
}
function list(value: unknown, path: string, nonempty = true): unknown[] {
  if (!Array.isArray(value) || (nonempty && !value.length)) {
    throw new Error(`manifest ${path}: expected ${nonempty ? 'a non-empty' : 'an'} array`)
  }
  return value
}
function timeout(obj: ObjectValue, path: string): void {
  if (obj.timeoutMs !== undefined) integer(obj.timeoutMs, `${path}.timeoutMs`, 1, 30000)
}

function validateInitScripts(value: unknown, path: string): void {
  for (const item of list(value, path, false)) {
    const script = object(item, path, ['localStorage'])
    if (
      !script.localStorage ||
      typeof script.localStorage !== 'object' ||
      Array.isArray(script.localStorage)
    ) {
      throw new Error(`manifest ${path}.localStorage: expected an object`)
    }
    for (const val of Object.values(script.localStorage)) {
      if (typeof val !== 'string')
        throw new Error(`manifest ${path}.localStorage: expected string values`)
    }
  }
}

/** Engine names from a manifest list or a `--browser` value, each one valid and listed once. */
export function parseBrowsers(value: unknown, where: string): BrowserName[] {
  if (!Array.isArray(value) || !value.length)
    throw new Error(`${where}: expected a non-empty list of ${BROWSERS.join(', ')}`)
  for (const name of value)
    if (typeof name !== 'string' || !(BROWSERS as readonly string[]).includes(name))
      throw new Error(
        `${where}: unknown browser ${JSON.stringify(name)}. Use ${BROWSERS.join(', ')}.`,
      )
  if (new Set(value).size !== value.length) throw new Error(`${where}: duplicate browsers`)
  return value as BrowserName[]
}

/** Validate structure without exposing session contents or executing setup prose. */
export function validateManifest(value: unknown, root?: string): Manifest {
  const m = {
    ...object(value, '', [
      'baseUrl',
      'viewports',
      'themes',
      'browsers',
      'initScripts',
      'routes',
      'capture',
    ]),
  }
  string(m.baseUrl, 'baseUrl')
  try {
    const url = new URL(m.baseUrl)
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw 0
  } catch {
    throw new Error('manifest baseUrl: expected an HTTP(S) URL without credentials')
  }
  // A hand-written manifest may stop at baseUrl and routes; fill the rest with plan's defaults.
  if (m.viewports === undefined) m.viewports = [...DEFAULT_VIEWPORTS]
  if (m.themes === undefined) m.themes = { ...DEFAULT_THEMES }
  const widths = list(m.viewports, 'viewports')
  for (const width of widths) integer(width, 'viewports', 1, 8192)
  if (new Set(widths).size !== widths.length)
    throw new Error('manifest viewports: duplicate widths')
  const theme = object(m.themes, 'themes', ['light', 'dark', 'method', 'key', 'only'])
  string(theme.light, 'themes.light')
  string(theme.dark, 'themes.dark')
  if (
    typeof theme.method !== 'string' ||
    !['media', 'class', 'localStorage'].includes(theme.method)
  ) {
    throw new Error('manifest themes.method: expected media, class or localStorage')
  }
  if (theme.key !== undefined) string(theme.key, 'themes.key')
  if (theme.only !== undefined && theme.only !== 'light' && theme.only !== 'dark')
    throw new Error('manifest themes.only: expected light or dark')
  if (m.browsers !== undefined) parseBrowsers(m.browsers, 'manifest browsers')
  if (m.initScripts !== undefined) validateInitScripts(m.initScripts, 'initScripts')
  if (m.capture !== undefined) {
    const policy = object(m.capture, 'capture', [
      'animations',
      'clock',
      'stabilityAttempts',
      'deviceScaleFactor',
      'ariaSnapshots',
      'stress',
      'bottomBars',
      'timeoutMs',
      'tileTimeoutMs',
      'accessibility',
    ])
    if (policy.tileTimeoutMs !== undefined)
      integer(policy.tileTimeoutMs, 'capture.tileTimeoutMs', 1000, 600000)
    if (policy.accessibility !== undefined && typeof policy.accessibility !== 'boolean')
      throw new Error('manifest capture.accessibility: expected boolean')
    if (
      policy.animations !== undefined &&
      (typeof policy.animations !== 'string' || !['allow', 'disabled'].includes(policy.animations))
    ) {
      throw new Error('manifest capture.animations: expected allow or disabled')
    }
    if (policy.bottomBars !== undefined && policy.bottomBars !== 'page-end')
      throw new Error('manifest capture.bottomBars: expected page-end')
    if (policy.clock !== undefined) {
      string(policy.clock, 'capture.clock')
      if (!Number.isFinite(Date.parse(policy.clock)))
        throw new Error('manifest capture.clock: invalid date')
      // A zone-less time is read in the machine's zone, so the same manifest pins different instants.
      if (!/(Z|[+-]\d{2}:?\d{2})$/i.test(policy.clock))
        throw new Error('manifest capture.clock: include Z or a UTC offset')
    }
    if (policy.stabilityAttempts !== undefined)
      integer(policy.stabilityAttempts, 'capture.stabilityAttempts', 2, 10)
    if (policy.stress !== undefined) {
      const kinds = list(policy.stress, 'capture.stress', false)
      for (const kind of kinds)
        if (typeof kind !== 'string' || !STRESS_KINDS.includes(kind as StressKind))
          throw new Error(`manifest capture.stress: expected ${STRESS_KINDS.join(', ')}`)
      if (new Set(kinds).size !== kinds.length)
        throw new Error('manifest capture.stress: duplicate kinds')
    }
    if (policy.ariaSnapshots !== undefined && typeof policy.ariaSnapshots !== 'boolean')
      throw new Error('manifest capture.ariaSnapshots: expected boolean')
    if (policy.deviceScaleFactor !== undefined)
      integer(policy.deviceScaleFactor, 'capture.deviceScaleFactor', 1, 3)
    timeout(policy, 'capture')
  }
  for (const [ri, rawRoute] of list(m.routes, 'routes').entries()) {
    const path = `routes[${ri}]`
    const route = object(rawRoute, path, ['path', 'params', 'states'])
    string(route.path, `${path}.path`)
    if (!route.path.startsWith('/') || route.path.startsWith('//') || /[?#\\]/.test(route.path)) {
      throw new Error(`manifest ${path}.path: expected a local route path without query or hash`)
    }
    if (route.params !== undefined) {
      if (!route.params || typeof route.params !== 'object' || Array.isArray(route.params)) {
        throw new Error(`manifest ${path}.params: expected an object`)
      }
      for (const v of Object.values(route.params)) string(v, `${path}.params`)
    }
    for (const [si, rawState] of list(route.states, `${path}.states`).entries()) {
      const sp = `${path}.states[${si}]`
      const state = object(rawState, sp, [
        'name',
        'storageState',
        'query',
        'setup',
        'todo',
        'exclude',
        'ready',
        'steps',
        'responses',
        'masks',
        'expectStatus',
        'initScripts',
      ])
      if (state.initScripts !== undefined)
        validateInitScripts(state.initScripts, `${sp}.initScripts`)
      if (state.expectStatus !== undefined)
        integer(state.expectStatus, `${sp}.expectStatus`, 100, 599)
      string(state.name, `${sp}.name`)
      for (const key of ['storageState', 'query', 'setup', 'exclude']) {
        if (state[key] !== undefined) string(state[key], `${sp}.${key}`)
      }
      if (state.todo !== undefined && typeof state.todo !== 'boolean')
        throw new Error(`manifest ${sp}.todo: expected boolean`)
      if (root && state.storageState && !state.todo && !state.exclude) {
        const file = join(root, String(state.storageState))
        if (!existsSync(file) || !statSync(file).isFile())
          throw new Error(`manifest ${sp}.storageState: file missing`)
      }
      if (state.ready !== undefined) {
        const ready = object(state.ready, `${sp}.ready`, ['selector', 'timeoutMs'])
        string(ready.selector, `${sp}.ready.selector`)
        timeout(ready, `${sp}.ready`)
      }
      if (state.steps !== undefined) {
        const steps = list(state.steps, `${sp}.steps`, false)
        if (steps.length > 50) throw new Error(`manifest ${sp}.steps: maximum 50 operations`)
        for (const step of steps) {
          const s = object(step, `${sp}.steps`, ['action', 'selector', 'value', 'key', 'timeoutMs'])
          if (
            typeof s.action !== 'string' ||
            !['click', 'hover', 'wait', 'fill', 'press'].includes(s.action)
          )
            throw new Error(`manifest ${sp}.steps.action: unsupported operation`)
          string(s.selector, `${sp}.steps.selector`)
          if (s.action === 'fill' && typeof s.value !== 'string')
            throw new Error(`manifest ${sp}.steps.value: expected string`)
          if (s.action === 'press') string(s.key, `${sp}.steps.key`)
          timeout(s, `${sp}.steps`)
        }
      }
      if (state.responses !== undefined) {
        for (const raw of list(state.responses, `${sp}.responses`, false)) {
          const response = object(raw, `${sp}.responses`, ['url', 'status', 'body', 'contentType'])
          string(response.url, `${sp}.responses.url`)
          integer(response.status, `${sp}.responses.status`, 200, 599)
          for (const key of ['body', 'contentType']) {
            if (response[key] !== undefined && typeof response[key] !== 'string')
              throw new Error(`manifest ${sp}.responses.${key}: expected string`)
          }
        }
      }
      if (state.masks !== undefined) {
        for (const raw of list(state.masks, `${sp}.masks`, false)) {
          const mask = object(raw, `${sp}.masks`, ['selector', 'reason'])
          string(mask.selector, `${sp}.masks.selector`)
          string(mask.reason, `${sp}.masks.reason`)
        }
      }
    }
  }
  return m as unknown as Manifest
}

/** Object-key order is irrelevant; array order remains part of capture behavior. */
export function fingerprint(value: unknown): string {
  const normalize = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(normalize)
    if (item && typeof item === 'object')
      return Object.fromEntries(
        Object.entries(item)
          .filter(([, value]) => value !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([key, value]) => [key, normalize(value)]),
      )
    return item
  }
  return sha256(JSON.stringify(normalize(value)))
}
