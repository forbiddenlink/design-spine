import type { BrowserName } from './names.ts'

export type ThemeMethod = 'localStorage' | 'class' | 'media'

export interface ThemesConfig {
  light: string
  dark: string
  method: ThemeMethod
  key?: string
  /** Capture just this theme, for an app that forces one. */
  only?: 'light' | 'dark'
}

export interface StateDef {
  name: string
  storageState?: string
  query?: string
  setup?: string
  todo?: boolean
  exclude?: string
  ready?: { selector: string; timeoutMs?: number }
  steps?: CaptureStep[]
  responses?: { url: string; status: number; body?: string; contentType?: string }[]
  masks?: { selector: string; reason: string }[]
  /** HTTP status this state is meant to return, such as 404 for a not-found page. */
  expectStatus?: number
  /** Replaces the manifest's initScripts for this state; [] captures with none, e.g. a cookie banner shown. */
  initScripts?: { localStorage: Record<string, string> }[]
  /** Set on states generated from capture.stress; never written in a manifest. */
  stress?: StressKind
}

/** Conditions that break layouts nobody tests: translated text, right-to-left, browser zoom. */
export type StressKind = 'long-text' | 'rtl' | 'zoom-200'
export const STRESS_KINDS: StressKind[] = ['long-text', 'rtl', 'zoom-200']

export type CaptureStep =
  | { action: 'click' | 'hover' | 'wait'; selector: string; timeoutMs?: number }
  | { action: 'fill'; selector: string; value: string; timeoutMs?: number }
  | { action: 'press'; selector: string; key: string; timeoutMs?: number }

export interface CapturePolicy {
  accessibility?: boolean
  animations?: 'allow' | 'disabled'
  clock?: string
  stabilityAttempts?: number
  timeoutMs?: number
  /** Longest one tile may take, start to finish, before it is recorded as an error. */
  tileTimeoutMs?: number
  /** Pixel density of captures, 1 to 3. 2 matches retina screens; screenshots are twice as large. */
  deviceScaleFactor?: number
  /** Record the page's accessibility tree beside each screenshot and compare it in diff. */
  ariaSnapshots?: boolean
  /** Add a generated stress-<kind> state to every route, copied from its ideal state. */
  stress?: StressKind[]
  /** `page-end` moves a fixed full-width bottom bar to the end of a full-page screenshot. */
  bottomBars?: 'page-end'
}

export interface RouteDef {
  path: string
  params?: Record<string, string>
  states: StateDef[]
}

export interface Manifest {
  baseUrl: string
  viewports: number[]
  themes: ThemesConfig
  /** Engines to capture in; absent means Chromium only. */
  browsers?: BrowserName[]
  initScripts?: { localStorage: Record<string, string> }[]
  routes: RouteDef[]
  capture?: CapturePolicy
}

export interface Flake {
  attempts: number
  /** Pixels that differ between the last two attempts. */
  changedPixels: number
  /** Bounding box of those pixels, in image coordinates. */
  region?: Box
  sizeChanged: boolean
  hint: string
}

export interface Box {
  x: number
  y: number
  w: number
  h: number
}

export interface Tile {
  id: string
  file: string
  route: string
  path: string
  state: string
  viewport: number
  theme: 'light' | 'dark'
  /** Absent on runs from before browsers existed, which are Chromium. */
  browser?: BrowserName
  status: number
  /** From the state's expectStatus: this status is the design, not a defect. */
  expectedStatus?: number
  consoleErrors: string[]
  pageErrors: string[]
  /** First 20 failed requests observed during capture; URL credentials/query/fragment removed. */
  requestErrors?: {
    url: string
    resourceType: string
    status?: number
    failure?: string
    /** Milliseconds from the start of navigation until the error was observed. */
    elapsedMs: number
  }[]
  overflowX: boolean
  /** Outermost elements whose right edge passes the viewport. box is in image pixels. */
  overflowOffenders?: { selector: string; box: Box; cssWidth?: number }[]
  blankRegions: { count: number; boxes: Box[] }
  brokenImages: string[]
  textClipped: { selector: string; text: string }[]
  /** Final path when navigation redirected (e.g. a gated route bouncing to /login). */
  redirectedTo?: string
  /** Non-fatal capture notes, such as a page that never went network-idle. */
  warnings?: string[]
  error?: string
  recipeHash?: string
  imageHash?: string
  /** sha256 of the accessibility-tree snapshot written beside the screenshot. */
  ariaHash?: string
  stability?: 'stable' | 'unstable'
  /** Why an unstable screenshot kept changing, from its last two attempts. */
  flake?: Flake
  masks?: { selector: string; reason: string; boxes: Box[] }[]
  accessibility?: {
    engine: string
    violations: { id: string; impact: string | null; help: string; targets: string[] }[]
    error?: string
  }
  diagnostic?: { stage: string; message: string }
}

export interface CoverageEntry {
  id: string
  route: string
  state: string
  viewport: number
  theme: 'light' | 'dark'
  browser?: BrowserName
  outcome: 'planned' | 'captured' | 'failed' | 'skipped' | 'excluded' | 'filtered'
  reason?: string
  /** Legacy: runs before `filtered` recorded route-filter omissions as `excluded`. */
  exclusionSource?: 'manifest' | 'route-filter'
}

export interface Provenance {
  commit: string | null
  dirty: boolean | null
  /** Version of Chromium when it was captured, else of the first engine. */
  browser: string
  /** Version of every engine in the run; absent on runs from before browsers existed. */
  engines?: Partial<Record<BrowserName, string>>
  runtime: string
  platform: string
  manifestHash: string
  policy: CapturePolicy
}

/** One approved tile in baselines/manifest.json, written by `spine approve`. */
export interface BaselineEntry {
  file?: string
  imageHash?: string
  /** Run the tile was approved from. */
  run?: string
  approvedAt?: string
  provenance?: Provenance
  recipeHash?: string
  ariaHash?: string
  masks?: Box[]
  /** Automatic findings the approver accepted with this baseline. */
  findings?: string[]
}

export interface RunRecord {
  id: string
  startedAt: string
  finishedAt: string
  baseUrl: string
  tiles: Tile[]
  schemaVersion?: 2
  coverage?: CoverageEntry[]
  /** Set when the manifest captured one theme; baselines of the other theme are not orphans. */
  themesOnly?: 'light' | 'dark'
  /** Engines this run captured; baselines of other engines are not orphans. */
  browsers?: BrowserName[]
  provenance?: Provenance
  /** Set on a run made with `--shard`; `spine merge` removes it. Other shards' tiles are `filtered`. */
  shard?: ShardInfo
}

/** Position of a run in a sharded capture; `index` is 1-based. */
export interface ShardInfo {
  index: number
  total: number
}

export type Decision = 'approve' | 'reject'

export interface ReviewEntry {
  decision: Decision | null
  note: string
  updatedAt: string
  anchor?: { x: number; y: number; imageHash: string }
}

/** A pinned note location as handed to an agent. `stale` means the screenshot changed after pinning. */
export interface HandoffAnchor {
  x: number
  y: number
  stale: boolean
}

export interface HandoffTile {
  id: string
  route: string
  state: string
  viewport: number
  theme: 'light' | 'dark'
  browser?: BrowserName
  /** `reject` is a reviewer's decision; `pending` is an undecided tile with automatic findings. */
  decision: 'reject' | 'pending'
  /** Absolute path of the captured screenshot. */
  screenshot: string | null
  note: string
  anchor: HandoffAnchor | null
  findings: string[]
  /** Absolute path of the approved baseline, or null when none exists. */
  baseline: string | null
  /** Cropped PNG around the anchor, present only when `--crop` wrote one. */
  crop?: string
}

export interface HandoffBrief {
  runId: string
  includeFlagged: boolean
  tiles: HandoffTile[]
}

export interface ReviewFile {
  tiles: Record<string, ReviewEntry>
}

export interface CritiqueIssue {
  severity: string
  what: string
  where: string
}

export interface CritiqueEntry {
  verdict: 'pass' | 'fix' | 'error'
  issues: CritiqueIssue[]
  error?: string
}

export interface CritiqueFile {
  model: string
  tiles: Record<string, CritiqueEntry>
}
