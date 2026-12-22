# Design Spine usage

Run from the root of the repo you are gating. State lives in `.design-spine/`.
Invoke as `bun <path-to-design-spine>/src/cli.ts <cmd>`, or run `pnpm link --global` in the design-spine checkout to get the `spine` bin. The CLI runs on Bun 1.3.13+. The npm package bundles Bun 1.3.13 and prefers a qualifying `bun` on your PATH, so you install Bun yourself only when running from a checkout.

## Flow

```bash
spine init                                  # first run: plan, doctor, capture, then spine review
spine plan                                  # draft design-spine.json from app/ or src/app/
# edit the manifest: fill dynamic params, seed empty/loading/error states, drop todo:true
spine doctor                                # validate configuration and unfinished coverage
spine capture --base http://localhost:3000  # route x state x viewport x theme -> PNGs + run.json
spine critique --only-flagged --limit 8     # optional vision pass through the claude CLI
spine review                                # http://localhost:4747 contact sheet
spine approve                               # approved tiles -> .design-spine/baselines/
spine diff --threshold 0.002                # compatible pixel-only check
spine diff --allow-new                      # report screens with no baseline as new instead of failing
spine diff --strict                         # complete, approved, compatible evidence gate
spine diff --summary summary.md             # also append a Markdown summary (used for the CI job summary)
spine report --out review.html              # portable offline evidence and saved decisions
spine lint --dir src                        # arbitrary Tailwind value ratchet, exit 1 on increase
spine status                                # writes .design-spine/status.json
spine prune --keep 5                        # delete old runs; baselines and latest are kept
```

## Commands

| Command | Notes |
|---|---|
| `init [--start cmd] [--base url] [--no-capture]` | Runs `plan` (skipped when `design-spine.json` exists, which is never overwritten), `doctor`, then `capture`, and prints the numbered steps and the next command (`spine review`, which it does not start). `--start` defaults to the `dev` script, else `start`, run with the package manager the lockfile implies (pnpm, bun, yarn, else npm). `--base` uses a running app instead. `--no-capture` stops after `doctor`. Exits like `doctor` (1 for unfinished coverage, 2 for invalid configuration) before capturing. |
| `plan [--app dir] [--sitemap url] [--storybook url] [--limit 200] [--base url] [--out file] [--force] [--all-states]` | With `--sitemap`, routes come from a sitemap.xml instead of `app/`, so any framework works: only URLs on the sitemap's own host are kept (`www.` ignored), entries with a query string are skipped, one level of sitemap index is followed, `baseUrl` defaults to the sitemap origin and `themes.method` is `media`. Every route gets the ideal state only. With `--storybook`, the Storybook root URL's `index.json` (or `stories.json` on a 404) becomes one route, `/iframe.html`, with one state per story, each carrying `id=<story-id>&viewMode=story` as its `query` and a `ready` selector on `#storybook-root` or `#root`. Docs pages, component-test variants and stories tagged `skip-design-spine` are skipped, `--limit` caps the stories, `baseUrl` is the Storybook root and `themes.method` is `media`. Without `--sitemap`: Route groups drop out of URLs. Dynamic routes get `params` placeholders and a `todo` ideal. A static route gets `loading` and `error` states when a `loading` or `error` file sits beside its page or in any ancestor segment, since those boundaries wrap every page below them. When `app/not-found` exists, `plan` adds a route at `/design-spine-missing-page` with a `not-found` state and `expectStatus: 404`, so the 404 page is captured and its status is not flagged. `--all-states` adds `empty`, `loading`, `error` and `partial` todo states to every route. New manifests start with `capture.animations: "disabled"` and `capture.stabilityAttempts: 3` so motion and late-settling pages do not show up as false changes; existing manifests are unchanged. Routes whose path contains `#`, `?` or a backslash cannot be written into a manifest, so `plan` skips them and prints a warning naming each one. Symlinked directories are not followed. |
| `doctor [--manifest f]` | Offline validation, session-file existence and coverage inventory. Exit 1 for unfinished/no capturable states, 2 for invalid configuration. |
| `report [--run latest] [--out review.html]` | Self-contained HTML with original screenshots, saved notes, coverage and capture findings. Refuses to overwrite an existing output file. |
| `capture --base url [--manifest f] [--routes /a,/b] [--browser chromium,firefox,webkit] [--shard i/n] [--concurrency n] [--docker] [--start "npm start"] [--start-timeout 120]` | `--start` runs the command through your shell, waits up to `--start-timeout` seconds for the base URL to answer, captures, then stops the command's whole process group; if the command exits first, the last lines of its output are shown. Checks that something answers at the base URL before launching a browser; if nothing does it exits 2 without creating a run, so a stopped dev server never replaces `latest`. `--browser` takes a comma-separated list of engines and overrides `browsers` in the manifest; an unknown name exits 2 and names the valid ones. See Browsers. Concurrency defaults to the CPU core count, clamped to 4..8 (capture mostly waits, so workers can exceed cores). Prints each flagged tile with its reasons. `--docker` captures inside a pinned Linux x64 Playwright image; see Matching CI baselines. Skips `todo` states. Reduced motion on. Scrolls in viewport steps so lazy content renders. Updates `.design-spine/latest`. Exits 1 when any tile fails to capture; the run stays reviewable. |
| `merge <runDir...>` | Combines the runs from `capture --shard` into one new run and makes it `latest`, so `diff`, `review`, `report` and `approve` work on it as on an unsharded run. It copies every screenshot and aria snapshot, keeps the shards' coverage and shared provenance, and carries review decisions from the previous latest run for unchanged screenshots. It refuses to merge when a shard is missing or given twice, when shards disagree on the shard total, manifest, browser, platform or capture policy, when they planned different tiles, or when two shards hold the same tile. See Sharding in CI. |
| `review [--run latest] [--port 4747]` | Keys: `j`/`k` move, `a` approve, `r` reject, `u` undo the last decision, `Enter` zoom. The "Contact sheet" toggle (with the filters) switches to dense film strips and is remembered in the browser; keys and decisions work the same. Writes `review.json`. Approving a flagged tile needs a note saying why its findings are acceptable; the UI opens the note, and the server answers 422 without one. Filters and search are kept in the URL. The Groups filter lists changed tiles that share one change, so a header restyle across 30 pages is one card: tiles group only when viewport, theme, changed-area box, size of change and the coarse pattern of changed pixels inside that box all match; anything doubtful stays ungrouped. "Approve group" lists every member, asks you to confirm, then saves one ordinary decision per member (each can be undone alone); any member can be opened first. |
| `critique [--run] [--only-flagged] [--only-changed] [--limit N] [--model sonnet] [--claude-bin claude] [--timeout 300]` | Claude models only. 2 in parallel. Writes `critique.json`. `--only-changed` sends only the tiles the run's last `spine diff` did not pass, so the cheap pixel diff decides where vision runs. `SPINE_CLAUDE_BIN` also sets the binary. A tile that runs past `--timeout` seconds is killed and recorded as `error`, and `critique` exits 1 when any critiqued tile ends in `error`. Claude gets only the `Read` tool and an allowlisted environment (`PATH`, `HOME`, `USER`, `LOGNAME`, `SHELL`, `TMPDIR`, `TERM`, `LANG`, and `LC_*`, `XDG_*`, `ANTHROPIC_*`, `CLAUDE_*`). Claude runs from a temp directory with only your user settings and no MCP servers, so the target repo's hooks and MCP config never load. Route query strings are left out of the prompt. Design rules come from `--repo` (default: the current directory), read in this order: `public/design-system.txt`, `.impeccable.md`, the `@theme` block, `DESIGN.md`. The prompt holds 40,000 characters of rules; when they do not fit, `critique` warns and names the files it cut. |
| `approve [--run] [--dry-run]` | Copies approved tiles to baselines atomically and records each baseline's image hash in `baselines/manifest.json`. `--dry-run` lists additions and replacements without writing. Every approval rewrites that manifest, so exclude `.design-spine` from your formatter and linter (for Biome, add `"!**/.design-spine"` to `files.includes`). Exits 2 without writing if that manifest exists but does not parse or does not have a `tiles` object. |
| `diff [--run] [--threshold 0.002] [--pixel-threshold 0.1] [--max-region 30] [--allow-subtle] [--strict] [--json] [--summary <file>]` | `--json` prints one JSON object, `{ policy, failed, gateReasons, rows }`, instead of the table, so an agent can read what changed without opening PNGs. Each row is `{ id, result, ratio, diffImage?, box? }`: `diffImage` is the absolute path of the diff image (only for tiles with changed pixels) and `box` is the `{x,y,w,h}` bounding box of the changed pixels (only for `CHANGED` and `subtle` tiles; a `subtle` box covers every byte-level difference). `failed` counts failed comparisons plus one when the strict gate has reasons. Warnings and gate reasons go to stderr so stdout stays valid JSON, and exit codes are unchanged. `diff.json` records the same rows. `--threshold` is a share of the whole page, so on a long page a changed button can stay under it. `--max-region` therefore also fails a tile when one changed area (changed rows at most 8 rows apart) holds more than that many changed pixels, 30 by default. Pixels that a move of up to one pixel explains do not count toward it, because browsers place text on fractional pixels and an unchanged label can land one pixel away in the next capture. An element that only moved by one pixel can therefore pass. `0` turns the limit off. It is recorded in `diff.json` so review marks the same tiles changed. Byte-identical capture and baseline files are `ok` without decoding. `--pixel-threshold` is pixelmatch's per-pixel color tolerance (0 to 1). A tile within both thresholds whose exact changed-pixel ratio still exceeds `--threshold` reports `subtle`: a faint change, such as a text color moving from `#16181d` to `#1d1f26`, that the tolerance hid. `subtle` fails unless `--allow-subtle`. Both thresholds are recorded in `diff.json` and used by review. `--summary` appends a GitHub-flavoured Markdown summary to the file: pass or fail, counts per result, a table of the tiles that are not `ok` with the size and position of each changed area (first 50, then "and N more"), approved baselines that no longer have a screen, and any strict gate reasons. Tile ids and reasons are escaped. Ratio of changed pixels. A size mismatch counts as changed. Tiles without a baseline report `new`. Diff images are written only for tiles with changed pixels. In strict mode a baseline whose bytes no longer match its recorded hash reports `modified-baseline`, and so does one whose recorded accessibility snapshot (`.aria.yml`) is missing or edited. A capture whose recorded snapshot is missing or edited reports `modified-capture`. A baseline or capture PNG that cannot be decoded reports `unreadable` for that tile, counts as failed, and the remaining tiles are still compared. A baseline manifest with the wrong shape exits 2. |
| `lint [--dir src] [--update] [--force] [--exceptions]` | `--update` refuses to raise the baseline without `--force`. A corrupt `lint-baseline.json` exits 2 instead of passing. |
| `status [--dir src]` | `{ lastRun, tiles, flagged, reviewed, approved, rejected, lintCount, lintBaseline, baselines }`. |
| `import lost-pixel [--config f] [--pages f] [--out design-spine.json] [--force]` | Writes a manifest from a Lost Pixel config's `pageShots`. The config file (`lostpixel.config.ts`, `.js`, `.cjs` or `.mjs`) is executed to read it, as Lost Pixel does, using its `default` export, then `config`, then the module. Pages that share a path become states of one route, and a query string moves into the state's `query`. `pageShots.mask` and page masks become comparison masks. All breakpoints and viewport widths become the shared `viewports`. A `172.17.0.1` Docker-bridge `baseUrl` is changed to `localhost`. Per-page threshold, per-page widths, `waitBeforeScreenshot` and `pagesJsonUrl` have no exact equivalent and are listed as notes; pass the saved JSON of `pagesJsonUrl` with `--pages`. Custom shots are not imported, and a config with `storybookShots` gets a pointer to `plan --storybook <url>`. |
| `prune [--keep 5] [--dry-run]` | Deletes run directories older than the newest `--keep`, never the run `latest` points at and never baselines. Prints what was (or would be) deleted and the space freed. A 300-tile run is roughly 50 MB. |
| `mcp` | Read-only MCP server over stdio. See Use from an MCP client. |
| `fleet index\|check\|list [--project name] [--run latest] [--fleet-dir dir] [--strict] [--top 5]` | Compares this project's screens with other projects you own, to catch a shared recipe before it ships. `index` adds or replaces this project in the fleet index (default `~/.design-spine/fleet`, or `SPINE_FLEET_DIR`). Only the widest viewport is used, cropped to the first 16:10 screen. `check` finds each screen's closest match in other projects of the same theme, prints `look` (CLIP image similarity: layout, type, composition) and `palette` (color histogram), and writes `.design-spine/fleet.json`. A screen is flagged at look 78% or above; palette is shown but never flags, because most sites share a white or near-black palette. `check` only warns; `--strict` exits 1 when a screen is flagged. Look needs the optional `@huggingface/transformers` package, which spine does not install for you (`npm install -D @huggingface/transformers`; the model downloads on first use, about 350 MB); without it fleet compares palette only and flags nothing. The 78% threshold comes from 31 live homepages (look p97 was 75%); treat a flag as a prompt to compare the two screens side by side, not as proof. |
| `refs add\|check\|list` | Measure reference sites into a named set (`refs add <url...> --set calm`), then show where this project's heading size, body size, scale, section padding, container width and radius sit against the set's middle half (`refs check --set calm`). Both sides use one extractor at 1440px. Writes `.design-spine/refs.json`. |
| `motion` | Load each route's first plain state at 1280px, wait for entrance animations, scroll to the bottom and report frame times (p50/p95/p99/worst), long animation frames and layout shift. Flags p95 above 33ms, a frame of 200ms or more, and layout shift above 0.1. Each page is measured 3 times and the median of each value is reported (`--runs n`, 1 to 20), because a single run can show a load-time freeze that does not repeat. By default pages are measured in a 1280px window at full speed, which on a fast laptop hides most stutter. Add `--phone` to slow the processor 4x and use a 390px touch window before trusting a clean result for mobile visitors. The review app shows the results and clips in its Motion panel. `--video` records a scroll-through clip per page in a second pass (recording would skew the timings). Writes `.design-spine/motion/motion.json`; `--strict` exits 1 on any issue. |

## Use from an MCP client

`spine mcp` serves three read-only tools over stdio so an agent can read the latest run without parsing files:

- `spine_status`: run id and times, tile count, approved, rejected and pending counts, flagged count, run directory, and the `spine review` command that opens the contact sheet.
- `spine_list_tiles`: route, state, viewport, theme, image path, image hash (`null` when the run did not record one) and review status for each tile. Pass `status` (`approved`, `rejected` or `pending`) to filter.
- `spine_changed_tiles`: the tiles that are not `ok` in the `diff.json` that `spine diff` wrote for the latest run (or the run named by the optional `run` argument): id, result, ratio, `box` (`{x,y,w,h}` of the changed pixels, `null` when there is none), diff image path and a plain-language reason. It does not run a diff; with no `diff.json` it returns an error telling the agent to run `spine diff`.

The server reads `run.json`, `review.json` and `diff.json` from the project it starts in (or `SPINE_CWD`). It registers no write tool, so it cannot approve or reject a tile. Decisions still come only from `spine review`.

To register it with Claude Code, run this from the project root:

```sh
claude mcp add spine -- spine mcp
```

## Matching CI baselines

Fonts and rendering differ between machines, so a baseline captured on a Mac fails `spine diff` on CI, and `--strict` also rejects it because the recorded platform differs. A plain Linux runner is not enough either: a docker baseline compared with a native `ubuntu-latest` capture differed by 0.3% to 1.6% of pixels on every tile of the demo site (fonts installed on the runner differ from the image). Baselines have to come from the same image that the gate captures in. There are two ways to get them.

### Capture on the runner (recommended)

You need no Docker and no Linux machine. A manually started workflow captures on the runner, and you approve the result locally.

1. Copy `examples/bless-baselines.yml` into `.github/workflows/` and start **Bless baselines** from the Actions tab. It runs the action with `capture-only: "true"`, which captures with `--docker` inside the runner, skips the comparison, the commit status and the pull request comment, and uploads the `design-spine-run` and `design-spine-report.html` artifacts. The job summary prints the run id and the commands below.
2. Download `design-spine-run` and unzip it into `.design-spine/runs/`. The directory has no `latest` pointer, so name the run by id.
3. Review and approve, then commit:

```bash
spine review --run <run id>
spine approve --run <run id>
git add design-spine.json .design-spine/baselines
```

`spine review` serves the contact sheet from the downloaded files and records your decisions in that run's `review.json`. `spine approve --run` copies only the tiles you approved into `.design-spine/baselines/`, after checking each file against the hash recorded at capture, and keeps the run's provenance (`linux/x64`) in `baselines/manifest.json`. A person is always the one who approves: the capture-only job never writes `review.json` or touches `baselines/`, so a run nobody reviewed promotes nothing (`spine approve` prints "No approved tiles in this run").

The same path accepts an intended change later. The gate job uploads `design-spine-run` too, so download it from a failing run, review it and approve it the same way. With a matrix, set `name-suffix` so each job's artifact has its own name.

`capture-only` is an action input, so it needs an action ref that ships it. The CLI itself is unchanged, so the default `version` works.

### Capture locally with Docker (alternative)

If you would rather capture on your own machine, capture with `--docker` on both sides. Locally:

```bash
spine capture --docker --base http://localhost:3000
spine review
spine approve
```

The first run builds `design-spine-capture:<playwright version>-bun<bun version>-<recipe hash>` from `mcr.microsoft.com/playwright:v<version>-noble` plus Bun (about 2.6 GB, cached by tag after that; the recipe hash changes when design-spine changes how the image is built, so an upgrade rebuilds it and removes the image built from the old recipe for the same Playwright and Bun versions; images for other versions stay until you remove them with `docker image rm`). Every build and run uses `--platform linux/amd64`, so runs record `provenance.platform` as `linux/x64` everywhere. The GitHub Action captures with `--docker` by default (input `docker`). Verified 2026-10-18: demo-site baselines captured with `--docker` on an Apple silicon Mac matched a `--docker` capture on `ubuntu-latest` with zero changed pixels on all 12 tiles. On Apple silicon the container runs under emulation and is slower.

- The image tag follows the installed Playwright version, which `design-spine` pins exactly, so a local install and the Action's global install of the same `design-spine` version build the same image and Chromium. Before this pin a caret range let the Action resolve a newer Playwright than a project's lockfile.
- The project root is mounted read-only at `/work`; only `.design-spine/` is writable. The container drops all Linux capabilities, cannot gain privileges, and gets its own 1 GB shared-memory area instead of the host's IPC namespace. If the CLI lives outside the root, its package directory is mounted read-only at `/spine`.
- `localhost`, `127.0.0.1` and `[::1]` in `--base` (or the manifest `baseUrl`) are rewritten to `host.docker.internal` for the container. The run still records the URL you passed.
- Each capture container is named `design-spine-capture-<pid>-<time>` and labelled with the CLI's process id. Ctrl-C or SIGTERM removes it. If the CLI is killed with SIGKILL, the next `--docker` capture removes the leftover container.
- On Linux hosts (CI runners) the container shares the host network, so `localhost` works as is. On macOS the app must accept connections from Docker Desktop or OrbStack, which it does when it listens on all interfaces (the Next.js default).
- Exits 2 when `docker` is not on PATH or the daemon is not running. The manifest must sit inside the project root.

## Browsers

Browser is a tile dimension next to viewport and theme. List the engines in the manifest, or pass them on the command line:

```json
{ "browsers": ["chromium", "firefox", "webkit"] }
```

```bash
npx playwright install firefox webkit
spine capture --browser chromium,firefox
```

The default is `["chromium"]`, and a Chromium-only manifest produces the same tile ids, filenames and baseline paths as before. Tiles from other engines carry the engine as a last segment: `home__ideal__390__light` is Chromium and `home__ideal__390__light__firefox` is Firefox. Each engine has its own baselines, so a Firefox capture is only compared with Firefox baselines.

One browser launches per engine and its contexts are reused, so the cost grows with the number of engines. A missing binary stops the capture with the `npx playwright install <engine>` command to run. `--docker` needs nothing extra, because the pinned image holds all three engines. In review the browser shows beside viewport and theme, with a Browser filter when a run holds more than one engine. Automatic checks run in every engine. `spine diff --strict` fails when a baseline's recorded browser version for an engine differs from the capture's.

The Action takes `browser` (for example `chromium,firefox`) and installs those engines on the runner when `docker` is `false`.

## Sharding in CI

A large manifest can take several minutes on one runner. `spine capture --shard <i>/<n>` captures slice `i` of `n` (1-based), so a matrix of `n` jobs captures in parallel, and `spine merge` joins the results.

Tiles are grouped by route, state, viewport and browser, and each group goes to one shard with both themes together, so the check that warns when a dark capture matches its light twin still works. Groups are dealt out in the order the manifest plans them, so the split is the same on every run and no shard holds more than one group beyond another. A shard whose number is above the group count captures nothing and writes an empty run. With several browsers, each browser is its own group, so one route in three engines can land on three shards. Every shard still launches every selected engine, so all shards record the same browser versions and `merge` accepts them.

A shard lists tiles that belong to other shards in its coverage as `filtered` with the reason "Captured by another shard", so they never count as failed or missing. The run records `shard: { index, total }`. `spine merge` takes each tile's outcome from the shard that captured it, removes `shard` from the result and writes one ordinary run.

Copy `examples/shard-capture.yml` into `.github/workflows/`. Its shape is:

1. A `capture` job with `matrix.shard: [1, 2, 3, 4]` runs `spine capture --docker --shard "${{ matrix.shard }}/4"` and uploads `.design-spine/runs` as `design-spine-shard-<n>`.
2. A `compare` job downloads every `design-spine-shard-*` artifact into `shards/`, runs `spine merge shards/*/*`, then `spine diff`.

Keep the shard count in the matrix and in the `--shard` argument the same. Pass the same `--routes` and the same manifest to every shard, because `merge` refuses shards that planned different tiles. The merge job needs your committed baselines, so check out the repository there as well; it does not need the app or a browser.

The Action has no sharding input. The Action captures and compares in one job, and sharding needs a merge between those steps, so the CLI workflow above is the supported route.

### Monorepos

Point the Action's `working-directory` input at the app that holds `design-spine.json`, with one job per app. Each app keeps its own manifest, baselines and `.design-spine/` directory, and `name-suffix` keeps the artifact names apart:

```yaml
jobs:
  design-spine:
    runs-on: ubuntu-24.04
    strategy:
      fail-fast: false
      matrix:
        app: [web, admin]
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      # Replace with the commands that build and start this app (one app per job, port 3000).
      - run: npm ci && npm run build --workspace ${{ matrix.app }}
      - uses: forbiddenlink/design-spine@v0.10.0
        with:
          working-directory: apps/${{ matrix.app }}
          base-url: http://localhost:3000
          name-suffix: ${{ matrix.app }}
```

With the CLI workflow, run each step with `working-directory: apps/<app>` (or set `defaults.run.working-directory`), and upload `apps/<app>/.design-spine/runs`.

## Action artifact names in a matrix

The GitHub Action uploads `design-spine-run` and `design-spine-report.html`. The report is not zipped, so the link in the job summary and pull request comment opens it in the browser. Before 0.10.0 it was a zip named `design-spine-report`; update any script that downloads it by name.

Artifact names must be unique within a workflow run, so two matrix jobs with the defaults collide and the second upload fails. Set the optional `name-suffix` input to a value that differs per job:

```yaml
- uses: forbiddenlink/design-spine@v0.10.0
  with:
    name-suffix: ${{ matrix.os }}
```

This uploads `design-spine-run-<suffix>` and `design-spine-report-<suffix>.html`, and the job summary and pull request comment link the suffixed report. An empty suffix (the default) keeps the names unchanged, with no trailing dash. The input arrives in 0.3.0; with a `version` input older than 0.3.0, leave `name-suffix` empty. Use only characters GitHub allows in artifact names (no `"`, `:`, `<`, `>`, `|`, `*`, `?`, `/` or `\`).

## Commit status for branch protection

Set `commit-status: "true"` and the Action posts a commit status named `design-spine`, or `design-spine/<name-suffix>` when `name-suffix` is set, so each matrix job gets its own required check. The workflow must grant `statuses: write`; it is opt-in so existing users need no new permission.

```yaml
permissions:
  contents: read
  statuses: write
steps:
  - uses: forbiddenlink/design-spine@v0.10.0
    with:
      commit-status: "true"
```

| State | When | Description |
| --- | --- | --- |
| `failure` | `spine diff` failed (drift, or the run did not finish) | `Design drift: a screen differs from its approved baseline` |
| `pending` | diff passed but screens are `new` (no baseline) or `subtle` (with `allow-subtle`) | `Review needed: N changed screens` |
| `success` | every screen matches its approved baseline | `All screens match approved baselines` |

The status targets the pull request head commit on `pull_request` events, else the pushed commit, and links to the workflow run. A failed post only logs a warning and never fails the job. The input arrives in 0.3.0.

## Automatic checks per tile (`run.json`)

Thresholds, detection method and limits for each check: [CHECKS.md](CHECKS.md).

`status`, `consoleErrors`, `pageErrors`, `overflowX`, `overflowOffenders` (up to 5 outermost elements past the right edge, with selector and box; content that scrolls inside its own box is ignored), `blankRegions` (visible box of at least 120x80 with no
text or media and near-zero pixel variance), `brokenImages`, `textClipped` (warning only, not flagged).

A state that mocks an error status does not record the browser's "Failed to load resource" console error for that response, so a designed error state is not flagged. A state with `expectStatus` (100 to 599) is flagged only when the page returns a different status. A dark tile byte-identical to its light twin gets a warning that the theme may not have applied. `ready.selector` waits for the first matching element, so a list selector works.

## Example manifest

```json
{
  "baseUrl": "http://localhost:3000",
  "viewports": [390, 1280],
  "themes": { "light": "light", "dark": "dark", "method": "localStorage", "key": "theme" },
  "initScripts": [{ "localStorage": { "cookie-consent": "rejected" } }],
  "routes": [
    { "path": "/", "states": [{ "name": "ideal" }] },
    {
      "path": "/dashboard",
      "states": [
        { "name": "ideal", "storageState": "auth/populated.json" },
        { "name": "empty", "storageState": "auth/empty.json" },
        { "name": "error", "query": "?forceError=1" },
        { "name": "loading", "todo": true, "setup": "stall the data request" }
      ]
    },
    { "path": "/blog/[slug]", "params": { "slug": "hello-world" }, "states": [{ "name": "ideal" }] }
  ]
}
```

Theme `method`: `localStorage` sets `key` to the `light`/`dark` value before load, `class` adds that class to
`<html>`, `media` only emulates `prefers-color-scheme`.

## Review diagnostics and recovery

Failed requests now include the HTTP status (400 or higher) or network failure code, resource type, URL, and elapsed milliseconds from the start of navigation. Expand **Note & details**, then **Diagnostic details** on a capture card to see them; JSON exports and offline reports retain the same details. Capture records the first 20 failed requests per tile, including errors observed before a successful retry or a failed readiness check. Request failures flag a tile even when the page itself returned HTTP 200; they do not mark a completed screenshot as a failed capture.

Recorded request URLs omit credentials, query strings and fragments, are limited to 500 characters, and redact non-HTTP URL contents. Headers and bodies are not recorded. Hostnames and paths remain useful for identifying the resource, so these details are not a complete privacy scrub; use non-sensitive fixture URLs. Existing console messages, screenshots and other capture fields keep their existing behavior. Older runs remain readable but need a new capture to gain request details.

In the screenshot viewer, the tile's findings and warnings are listed under the comparison details. **Show findings** outlines the possible blank areas and the elements wider than the viewport recorded by capture. **Jump to** scrolls to a chosen area, including one far down a long page. These outlines apply to the current screenshot (including Compare both); they are disabled for baseline/difference evidence. Other diagnostics remain in the capture details because their coordinates were not recorded.

If a comparison image expires during a long review, **Refresh evidence** requests a new comparison without reloading the page or clearing note drafts. A missing current capture still needs its capture file restored.

Usage errors (unknown options, missing arguments) exit 2. The CLI rejects non-finite or out-of-range numeric options: threshold must be 0–1; concurrency must be an integer from 1–32; critique limit must be a positive integer; port must be an integer from 0–65535 (0 selects an available port). Capture also rejects route/state combinations that produce the same filename before starting the browser. Use distinct state names for colliding combinations; existing filename and baseline formats remain unchanged. Non-ASCII characters in a route become `u` plus the hex code point (`/关于` is `u5173u4e8e`), so such routes no longer collapse into `home`; ASCII routes keep their current filenames. Filenames that differ only by case count as the same filename.

An absent review file starts an empty review. A damaged review file does not: loading/saving stops so existing bytes are preserved. Repair the file from a trusted copy before retrying; Design Spine does not automatically replace damaged reviews.

## Start and verify locally

Development is pinned to Node 22.23.4 (`.node-version`) and pnpm 12.6.0; the CLI runs with Bun (verified with 1.3.13). Run `pnpm install --frozen-lockfile`, then `pnpm exec playwright install chromium firefox webkit` (the browser tests need all three). Install browsers separately from the compiled CLI. `pnpm build` writes `dist/spine`; the `dist` directory is ignored. These commands were tested on macOS arm64; other platforms still need verification.

For a first project, run `plan`, fill the route parameters, then run `doctor`. `setup` is guidance for a human: it is never executed. Remove `todo` only when an executable state is ready. Use `exclude` with a written reason for a deliberate omission. A route filter is a partial capture, not an intentional manifest exclusion.

The review server binds to loopback and accepts only localhost/127.0.0.1 hosts. Run history covers sibling run directories. Switching runs is disabled while notes, requests or failed saves remain outstanding. A failed switch disables review controls until loading succeeds. Opening a screenshot adds a `tile` URL parameter; the `run` parameter identifies a selected historical run.


## Reproducible state recipes

Optional manifest fields are additive; existing manifests remain valid. Unknown fields and malformed values fail validation before capture.

```json
{
  "capture": {
    "animations": "disabled",
    "clock": "2026-10-10T12:00:00Z",
    "stabilityAttempts": 3,
    "timeoutMs": 5000,
    "accessibility": true,
    "deviceScaleFactor": 2
  },
  "routes": [{
    "path": "/dashboard",
    "states": [{
      "name": "error",
      "responses": [{ "url": "**/api/dashboard", "status": 503, "body": "Unavailable" }],
      "steps": [{ "action": "click", "selector": "button[data-open-details]" }],
      "ready": { "selector": "[role=alert]", "timeoutMs": 5000 },
      "masks": [{ "selector": "[data-live-clock]", "reason": "Live clock is reviewed separately" }]
    }]
  }]
}
```

This is an excerpt. Only `baseUrl` and `routes` are required: a manifest without `viewports` captures at 390 and 1280, and one without `themes` follows the operating system's color scheme (`"method": "media"`). `themes.only` (`"light"` or `"dark"`) captures a single theme, for an app that forces one (for example `<html class="dark">`): every screen is shot once instead of twice, tile ids keep their usual `__light` or `__dark` suffix so existing baselines stay valid, and the unused theme is not reported as missing or as an orphan baseline. Leave it out to capture both. `spine capture` suggests it when every dark tile is identical to its light twin. A state's `initScripts` replaces the manifest's list for that state only; `"initScripts": []` captures with none, for example to review a cookie banner the global entry dismisses. Supported steps are `click`, `hover`, `fill` (with `value`), `press` (with `key`) and `wait` for a visible selector. Each supports `timeoutMs` from 1 to 30,000; at most 50 steps are allowed. Responses are Playwright URL patterns fulfilled before navigation. Service workers are not intercepted by page routing; a fixture must actually reach the routed request. No arbitrary JavaScript is evaluated from configuration.

`stress: ["long-text", "rtl", "zoom-200"]` adds a generated `stress-<kind>` state to every route, copied from its `ideal` state (or its first state) so it uses the same data, steps and readiness. `long-text` replaces visible text and placeholders with accented copy about 40% longer, the usual stand-in for German or Finnish; `rtl` sets `dir="rtl"` on `<html>`; `zoom-200` renders at half the CSS width and twice the density, which is what 200% browser zoom does, so the screenshot keeps its pixel width and WCAG reflow problems show. A state the manifest already names `stress-<kind>` takes precedence, and a todo or excluded source makes its copies todo or excluded. Generated states are ordinary tiles: they are flagged, reviewed, approved and diffed like any other.

`ariaSnapshots: true` writes the page's accessibility tree (Playwright's aria snapshot of `<body>`) beside each screenshot as `<tile>.aria.yml`, and `approve` promotes it with the screenshot after checking its hash. `diff` then reports `structure-changed` when the pixels match but the tree does not, such as a button that lost its accessible name or a heading that changed level, and writes the changed lines to `diff/<tile>.aria.diff`; it fails like `CHANGED`. Review shows the removed and added lines in the inspector, and such tiles never count as matching their baseline. Text that changes on every run also changes the tree, so pin it with `capture.clock` or fixture data. Tiles captured without the option are compared by pixels only.

`tileTimeoutMs` (1,000 to 600,000, default 120,000) caps one tile from start to finish. A tile that runs past it, for example a page stuck in a script loop, is recorded with an error naming the stage it reached, and the rest of the run continues.

`deviceScaleFactor` (1 to 3, default 1) captures at that pixel density, so 2 shows what a retina screen shows, including hairlines and image sharpness. Screenshots grow by the same factor; masks, blank regions and overflow outlines are recorded in image pixels. It is part of the capture policy, so baselines captured at another density are reported as incompatible.

`bottomBars: "page-end"` moves fixed bars that span the bottom of the screen, such as a phone tab bar, to the end of the page before the screenshot. Without it a full-page screenshot paints the bar once at the bottom of the first screen, over content that is then never compared. It is off by default. It is part of the capture policy, so review and approve new baselines after you set it.

A fixed clock sets the page's Date value and must end in `Z` or a UTC offset, so every machine pins the same instant; timers continue running. It does not reach your server: a "2 days ago" label rendered on the server still changes from day to day and fails the check. Seed that data relative to the current day, or mask the label. Setting a clock also replaces `Math.random` with a seeded generator, fixed per tile, so pages that pick random content render the same on every run. Reduced motion is always requested. Disabling animations affects screenshot capture. Stability checks compare consecutive encoded screenshots, up to 2–10 attempts, 150 ms apart. They are a bounded sample, not proof that a page can never change. Dynamic content, including masked content, can still make stability fail.

Masks require a selector and reason and must match a visible element. Current and approved-baseline mask boxes are ignored for pixel comparison; their areas still count in the full-image ratio denominator. Original screenshots remain untouched and are available in inspection, download and reports. Changing the recipe or its masks requires a newly reviewed and explicitly promoted baseline for strict sign-off.

Capture records a version-2 coverage inventory, image hashes, per-tile recipe fingerprints, and commit/dirty status, browser, runtime, platform and capture policy. Session contents are not copied into this metadata or reports. Recipe fingerprints include configured session-file paths, not their file contents. Failed readiness, recipe and session initialization are recorded per tile, with a failure stage. Scrolling is bounded to 100 steps and 100,000 pixels; very long/infinite pages fail instead of growing indefinitely.

When `accessibility` is enabled, axe scans the rendered state for WCAG 2/2.1 A/AA tagged rules. Findings and scan errors appear in capture details and reports. Strict mode fails when that requested scan is missing, failed or contains violations. Automated testing is partial; it does not establish WCAG conformance. See [Playwright's accessibility testing guidance](https://playwright.dev/docs/accessibility-testing).

## Complete sign-off and evidence inspection

`spine diff` fails on a captured screen with no baseline, as well as on changed or unreadable captures. Unchanged screens do not need a new review in that run. To report new screens without failing, pass `--allow-new` (the GitHub Action input is `allow-new: "true"`). Before 0.7 this was reversed: missing baselines passed unless you set `--require-baselines`, which is still accepted. This does not require full coverage or matching provenance; use `--strict` for those guarantees. When both flags are present, strict sign-off still applies. The recorded diff and job summary identify the selected policy.

Default `diff` retains its prior behavior: new tiles are reported without failing solely for missing baselines. `diff --strict` requires known full coverage, every non-excluded tile captured and human-approved, unchanged pixel results, verified original image hashes, matching capture recipes and compatible browser/runtime/platform/policy. Unfinished, failed, filtered, unstable, pending, rejected, missing-baseline, changed-size and incompatible evidence fail. Only explicit manifest exclusions with reasons are permitted. An approved baseline whose screen is no longer in the run (its route or state was removed or renamed) also fails strict; plain `diff` warns about it. To retire such a screen, delete its PNG and its entry in `.design-spine/baselines/manifest.json`. Legacy runs remain readable but cannot pass strict mode; recapture and review them. No command automatically changes review decisions.

An undecided tile can inherit approval when its screenshot bytes and automatic findings match the approved baseline. Strict diff verifies the recorded image hashes against both files. Console errors, page errors, failed requests and broken images are compared by detail, so a different error with the same count sends the screen back for review. For an older baseline that recorded only counts for these errors, review the tile and run `spine approve` once to save the new evidence. Review labels these tiles **Matches baseline** and leaves them out of Pending, **Only unreviewed** and **Next pending**. An explicit rejection still fails. Any byte difference, even within the threshold, needs a new decision.

On the first run, strict mode fails until screenshots have been reviewed and explicitly promoted with `spine approve`. The review UI's Approve button saves the review decision; the CLI command copies approved evidence into the baseline. Reviewing alone does not create baselines or make a missing-baseline strict check pass.

Use **Only changed**, **Only flagged** and **Only unreviewed** together to form review queues. Route navigation shows reviewed/total captured counts. Coverage is separate from review completion and exposes unfinished or excluded states.

**Only capture warnings** selects captures with non-fatal notes such as fixed overlays, unsettled assets or network-idle timeouts. It combines with the other filters and resets pagination; **Clear filters** resets it too. Clipped-text hints alone are not capture warnings. Warnings alone do not make a capture flagged, so combining this filter with **Only flagged** shows captures that have both.

Open the coverage summary to see a matrix of route/state rows and width/theme columns. Captured cells show their current decision; selecting one clears the review filters and opens that exact screenshot, including captures on another page. Failed, unfinished, excluded, filtered, not-yet-captured and missing evidence have explicit labels and cannot be approved through the matrix. Cells outside a row's planned combinations say **Not planned**. Coverage reasons and capture environment remain available below the matrix. Legacy runs still show coverage as unknown.

On narrow screens, **Filters** expands the secondary review controls and shows how many are active when collapsed. Search remains available above the screenshots. Expanding the window restores the full filter bar.

In the **Current** view, hold `B` to flash the baseline in the same place; release it to return. Flipping two images at one position is the quickest way to see a shift.

In inspection, **Changed area** jumps to regional differences even when the whole-image change ratio is below the threshold. Nearby changed rows are grouped; at most 100 vertical regions are returned. **Compare both** shares a scroll container; **Overlay** blends baseline and current with adjustable opacity. Overlay is unavailable when dimensions differ.

A note can have one saved location on the original image. Use **Locate note on screenshot**, or enter X/Y pixel coordinates inside the note details for keyboard access. A marker and **Go to note location** show its position. Saving checks the screenshot's actual hash and bounds; a stale location is rejected. The location stays attached to its image hash when the note or decision changes. Clearing it leaves the note intact.

**Export** downloads JSON. **Offline report** downloads static HTML with embedded originals, confirmed decisions, notes, coverage, provenance, masks and capture diagnostics. Export is disabled while drafts, failed saves or pending requests remain. Reports contain no remote resources or scripts; they are read-only and do not promote baselines. Reports refuse paths outside the run directory and cap original image bytes at 100 MiB. Comparison images and interactive overlays are available in the local workspace, not embedded into the offline report.

## Explained token exceptions

For a deliberate arbitrary-value exception, put a comment immediately before the affected source line:

```tsx
// spine-allow-next-line: Match the fixed dimensions of the external embed
const frameClass = 'h-[313px]'
```

JSX `{/* spine-allow-next-line: reason */}` comments also work. A blank reason has no effect. The exception covers only the next line. `spine lint --exceptions` lists exempt values and reasons so they remain reviewable; normal lint counts the remaining values. This is a lexical check, not a complete Tailwind or design-quality assessment.

## Verify the review interface

`pnpm test` includes a synthetic 64-capture workflow with mixed decisions, long routes, missing coverage, pagination, mobile filters and keyboard focus recovery. It also checks the website demo's comparisons, rejection notes, reset and accessibility. The demo never writes a review or promotes evidence.

`pnpm test:visual` compares the review grid, coverage matrix, inspector and website example with checked-in screenshots. Review screens cover 390, 630 and 1260 pixels in light and dark themes. It uses the same version-pinned Linux x64 Playwright/Bun image as Docker capture, with networking disabled, so local and CI rendering match. Docker must be running; the image is downloaded on first use. Test containers use `--rm` and create no persistent volumes. The website's fonts are self-hosted in `site/fonts/` (SIL Open Font License, texts alongside), so the page makes no external font request and renders the same with networking disabled.

Missing baselines fail. Intentional visual changes require `pnpm test:visual:update`, inspection of the resulting files in `tests/visual-baselines/`, then a passing `pnpm test:visual` run. Never update baselines just to silence an unexpected failure. Failed comparisons write actual, expected and difference images to `.design-spine/visual-results/`; CI uploads that directory on failure.

The review HTML loads fixed local script/style assets from `src/ui/`. The extracted JavaScript and CSS are checked by `pnpm lint`. After changing asset handling, run `pnpm build` and `SPINE_REVIEW_BIN=dist/spine pnpm test tests/review-browser.test.ts tests/review-workflow-browser.test.ts` to check the compiled binary as well as source execution.
