# Migrate from Lost Pixel to Design Spine

## Why this guide exists

The Lost Pixel GitHub repository is archived. Its last push was on 2026-04-22, and the last npm release, 3.22.0, shipped on 2024-11-14. The Lost Pixel site now shows a "Figma and Lost Pixel" announcement banner. This guide does not say what will happen to Lost Pixel's hosted platform, because that is not public as far as we could verify. If you depend on the platform, ask Lost Pixel directly.

You can move without waiting for an answer. Design Spine runs on your machine, needs no account, and reads your existing `lostpixel.config` to draft its first manifest.

## Who this is for

This guide fits you if all of these are true:

- You use Lost Pixel's **page shots** (`pageShots`) to screenshot URLs of a running web app.
- You want a local review step and a CI gate, and you are fine reviewing screens in a browser on your own machine.
- Your app is a Next.js app, or at least a site that serves plain URLs. `spine plan` reads Next.js, SvelteKit, Astro and Nuxt file routes, and the manifest works with any URL.

It fits Storybook only partly, and not Ladle, Histoire or custom shots. `spine plan --storybook <url>` plans one tile per story, but the import does not read `storybookShots`, and Design Spine has no dependency-based story skipping. See [Honest differences](#honest-differences).

## Walkthrough: `spine import lost-pixel`

From the project root, where your Lost Pixel config lives:

```bash
npx spine import lost-pixel
npx spine doctor
npx spine capture --start "npm run start"
npx spine review
npx spine approve
```

Design Spine runs on Bun. The npm package bundles Bun 1.3.13 for macOS, Linux and Windows on x64 and arm64. On other platforms, install Bun 1.3.13 or newer yourself.

### What the import reads

The command looks for `lostpixel.config.ts`, `.js`, `.cjs` or `.mjs`, or the file you pass with `--config`. It **executes** that file, as Lost Pixel does, and uses the `default` export, then `config`, then the module itself. Only run it on a config you trust.

It reads these parts of the config:

- `pageShots.pages`: each entry needs a string `path` and a string `name`. An entry without both is skipped, with a note.
- `pageShots.baseUrl`, which becomes `baseUrl`. If it is the Docker bridge address `172.17.0.1`, the import changes it to `localhost` and says so.
- `breakpoints` and `pageShots.breakpoints`, plus each page's own `breakpoints` and `viewport.width`. All of them are merged into one shared list of `viewports`.
- `pageShots.mask` and each page's `mask`. Each selector becomes a comparison mask with the reason "Imported from Lost Pixel mask".
- `pageShots.pagesJsonUrl`, only as a note. The import does not fetch the URL. Save its JSON to a file and pass `--pages pages.json`, which must hold a JSON array of pages in the same shape as `pageShots.pages`.

### How pages become routes

- Pages that share a path become states of one route. A page that is alone on its path gets the state name `ideal`.
- When several pages share a path, each state takes its page's `name`. Duplicate names get a numeric suffix.
- A query string moves into the state's `query`. A `#fragment` is dropped, with a note.
- A path without a leading slash gets one.

### What the import adds that Lost Pixel did not have

- **Themes.** The manifest gets a light theme and a dark theme, using the `prefers-color-scheme` media query. Every route is captured in both, so you get twice the tiles you had. If your app switches themes with a class or localStorage, edit `themes.method` and the key in `design-spine.json`. If you do not want dark mode, you can remove it there.
- **Capture policy.** Animations are disabled and each tile is captured up to 3 times to confirm it is stable.
- **Default widths.** If your config has no breakpoints, the viewports are 390 and 1280.

### What is not imported

- **Storybook, Ladle, Histoire and custom shots** (`storybookShots`, `ladleShots`, `histoireShots`, `customShots`). If the config has no `pageShots`, the import fails with an error. If it has both, only the page shots come over. For `storybookShots`, the error or a note gives the matching command, `spine plan --storybook <url>`.
- **Your existing baselines.** Lost Pixel's baseline images are not copied. You capture fresh screenshots, review them and approve them. Your first approval run is your new baseline.
- **Per-page `threshold`.** Design Spine compares with one `spine diff --threshold` for the whole run. The import prints a note for each page that had its own.
- **Per-page widths.** A page's own `breakpoints` or `viewport` width is added to the shared list, so every route is captured at every width. The import prints a note.
- **`waitBeforeScreenshot`.** It is not copied. Set a `ready` selector on the state for whatever the page waits on.
- **Everything else in the config**, including the global `threshold`, `failOnDifference`, `generateOnly`, retries, `shotConcurrency`, timeouts, `beforeScreenshot`, `filterShot`, `browser`, image paths, and the platform keys. The import ignores them. See the table below.

Read the notes the command prints. Each one points at a setting you may need to adjust.

### After the import

1. Run `spine doctor`. It validates the manifest and lists unfinished coverage without opening a browser.
2. Run `spine capture --start "npm run start"`, or start your app yourself and pass `--base`. Capture prints each screen it flagged, for example horizontal overflow or console errors.
3. Run `spine review`, open the contact sheet, and approve or reject each tile.
4. Run `spine approve` to promote the approved tiles to baselines, then commit `design-spine.json` and `.design-spine/baselines/`.
5. From then on, `spine diff` compares a new capture with those baselines.

## Config mapping

| Lost Pixel option | Design Spine equivalent | Imported? |
|---|---|---|
| `pageShots.pages[].path` | Route `path`, with a `?query` moved to the state's `query` | Yes |
| `pageShots.pages[].name` | State `name`, or `ideal` when the page is alone on its path | Yes |
| `pageShots.baseUrl` | `baseUrl` in `design-spine.json`, or `spine capture --base` | Yes |
| `pageShots.pagesJsonUrl` | Save the JSON, then `spine import lost-pixel --pages file.json` | Note only |
| `breakpoints`, `pageShots.breakpoints` | `viewports` | Yes |
| Page `breakpoints`, `viewport.width` | Added to the shared `viewports` | Yes, with a note |
| Page `viewport.height` | Not read. Only the width is used | No |
| `pageShots.mask`, page `mask` | State `masks`, each with a selector and a reason | Yes |
| Page `threshold` | Not supported per route. One `spine diff --threshold` applies to the run | Note only |
| Global `threshold` | `spine diff --threshold` (default 0.002) and `--pixel-threshold` (default 0.1). The units differ, so tune by running it | No |
| `waitBeforeScreenshot` | State `ready` selector, or `capture.clock` for time-dependent pages | Note only |
| `beforeScreenshot` | State `steps` (for example a click) and `initScripts` (localStorage). Arbitrary code is not supported | No |
| Login or cookies in a hook | State `storageState` file, or `initScripts` | No |
| `filterShot` | `spine capture --routes /a,/b`, or `exclude` with a reason in the manifest | No |
| `storybookShots` | Not imported; run `spine plan --storybook <url>` | No |
| `ladleShots`, `histoireShots` | Not supported | No |
| `customShots` | Not supported | No |
| `flakynessRetries`, `waitBetweenFlakynessRetries` | `capture.stabilityAttempts` (captures each tile repeatedly to check it is stable) | No |
| `shotConcurrency` | `spine capture --concurrency` | No |
| `imagePathBaseline`, `imagePathCurrent`, `imagePathDifference` | Fixed layout under `.design-spine/` (`baselines/`, `runs/`, `latest`) | No |
| `failOnDifference` | `spine diff` exits 1 on drift. Use `--allow-subtle` to report faint color shifts without failing | No |
| `generateOnly` | `spine capture` alone | No |
| `lostPixelProjectId`, `apiKey`, platform mode | Not applicable. Nothing is uploaded | No |
| `browser`, `timeouts` and other Playwright settings | Chromium through Playwright, pinned by the Design Spine version | No |

If a Lost Pixel option is missing from this table, assume it has no equivalent and check [docs/USAGE.md](USAGE.md).

## CI: swap the action

Replace your Lost Pixel step with the Design Spine action. Keep the step that starts your app.

Before, roughly:

```yaml
- uses: lost-pixel/lost-pixel@v3.22.0
  env:
    LOST_PIXEL_API_KEY: ${{ secrets.LOST_PIXEL_API_KEY }}
```

After:

```yaml
- run: npm run build && (npm start &) && npx wait-on http://localhost:3000
- uses: forbiddenlink/design-spine@v0.10.0
  with:
    base-url: http://localhost:3000
```

Then:

1. Delete the `LOST_PIXEL_API_KEY` secret from the repository if you no longer use the platform.
2. Commit `design-spine.json` and `.design-spine/baselines/`. Baselines live in your repository, not on a server.
3. Capture your baselines with `spine capture --docker`. The action captures in the same pinned Linux image by default, so a baseline approved on your laptop matches CI. See [Matching CI baselines](USAGE.md#matching-ci-baselines).
4. Optional inputs: `comment: "true"` posts one sticky pull request comment, `commit-status: "true"` posts a `design-spine` status you can require in branch protection, and `allow-new: "true"` reports a captured screen with no baseline as new instead of failing the job.

The job fails when any screen differs from its approved baseline. It uploads two artifacts, `design-spine-run` and `design-spine-report.html`. The job summary links the report, one offline HTML file that opens in the browser.

To accept a change in CI, download the run artifact into `.design-spine/runs/`, run `spine review --run <id>`, approve, run `spine approve --run <id>`, and commit the new baselines.

## Honest differences

- **Page shots only.** If most of your Lost Pixel coverage is Ladle, Histoire or custom shots, Design Spine will not replace it. Keep another tool for those. Storybook works through `plan --storybook`, without TurboSnap-style skipping of unchanged stories.
- **Approval is a person, not a platform.** Review happens in a local browser UI, and approval is recorded in files you commit. There is no hosted dashboard, no shared review link and no per-reviewer accounts. The offline report (`spine report`) is the thing you can share.
- **Everything is local.** Screenshots are never uploaded. That also means nothing keeps your history for you: prune old runs with `spine prune`, and keep baselines in git.
- **More tiles than you had.** Each route is captured at every viewport and in both themes, and `spine plan --all-states` can draft more states per route. Expect a larger first review, then small ones.
- **Extra checks.** Capture also flags horizontal overflow, console and page errors, broken images, blank regions and failed requests. You may see findings on screens that Lost Pixel passed, because it did not look for them.
- **Different comparison.** Design Spine compares per pixel with a tolerance, fails on a small change in one area even on a long page (`--max-region`), can fail on a faint color shift it calls "subtle", and can fail when the accessibility tree changes while pixels do not (`ariaSnapshots`). Numbers will not line up with Lost Pixel's threshold, so expect to tune.
- **Chromium only, and Bun underneath.** Read the [Limits](../README.md#limits) section before you commit. Windows is not verified.
