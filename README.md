# Design Spine

Look at every screen before you ship it.

Design Spine screenshots every route of your Next.js app in every state, width and theme, flags what broke, and gives you one contact sheet to approve or reject each screen. Approved screens become baselines, and `spine diff` fails CI when a screen drifts from what a person approved.

Everything runs on your machine. No account, no upload, no per-snapshot bill.

[![Design Spine MCP server](https://mcprush.com/badge/design-spine-mcp/card.svg)](https://mcprush.com/to/design-spine-mcp?ref=badge)
[![Listed on mcpservers.org](https://mcpservers.org/badge.svg)](https://mcpservers.org/servers/forbiddenlink/design-spine)

![Design Spine contact sheet](docs/images/contact-sheet.png)

## Why

Most UI gets built and checked in one state: the happy path, at desktop width, in light mode. AI coding agents make this worse, because they build screen by screen and never open the 390px dark-mode empty state. Design Spine makes the full matrix visible and makes "someone looked at it" a recorded fact instead of a hope.

## Quick start

Requires Node.js 22.12 or newer (`engines` in `package.json`) and a running copy of your app. The CLI runs on [Bun](https://bun.sh), which the npm install bundles, so you do not install it yourself. A Bun 1.3.13+ already on your PATH is used first.

```bash
npm install -D design-spine
npx playwright install chromium

npx spine demo        # no app yet? try it on a bundled demo site in about a minute
npx spine init        # guided first run: plan, doctor, capture; then run review

# or step by step:
npx spine plan        # reads app/ and drafts design-spine.json
npx spine capture     # screenshots route x state x 390/1280 x light/dark
                      # or: npx spine capture --start "npm run dev" to start and stop the app for you
npx spine review      # opens the contact sheet at http://localhost:4747
```

![spine doctor, capture and diff in a terminal](docs/images/cli-demo.gif)

In the contact sheet, press `j`/`k` to move, `a` to approve, `r` to reject, `u` to undo and `Enter` to inspect a screenshot at full size against its baseline. Screens byte-identical to an approved baseline show as **Matches baseline** and stay out of the queue. The "Contact sheet" toggle lays the same screens out as dense film strips, with approved frames circled and rejected frames crossed.

## What it checks on every screenshot

- HTTP errors, redirects and failed captures
- Console errors and uncaught page errors
- Horizontal overflow (the classic mobile bug), naming the element that causes it
- Near-blank regions, such as cards that rendered empty
- Broken images and clipped text
- Fixed overlays covering content, such as cookie banners and chat widgets
- Dark mode that never applied (a dark capture identical to light)
- Optional: axe accessibility scan, accessibility-tree snapshots that fail `diff` when the structure changes under unchanged pixels, repeat-capture stability, retina captures, and a Claude vision critique

Automatic checks never count as approval. Only a person approves, and approving a screen with findings needs a written reason. How each check is detected, and its limits: [docs/CHECKS.md](docs/CHECKS.md).

## Reach the states nobody opens

Empty, loading and error states need data. Describe them in `design-spine.json` with mocked responses and interaction steps instead of seeding a database:

```json
{
  "path": "/dashboard",
  "states": [
    { "name": "ideal", "storageState": "auth/populated.json" },
    {
      "name": "error",
      "responses": [{ "url": "**/api/dashboard", "status": 503, "body": "Unavailable" }],
      "ready": { "selector": "[role=alert]" }
    }
  ]
}
```

Set `"capture": { "stress": ["long-text", "rtl", "zoom-200"] }` to also capture every route with translated-length text, right-to-left layout and 200% zoom, without writing those states yourself.

`spine doctor` lists every state you have not made capturable yet, so missing coverage stays visible instead of silently passing.

## Hand off fixes

Rejected screens and their pinned notes turn into a brief an agent can act on:

```bash
spine handoff | claude -p "Fix these"        # Markdown brief to stdout
spine handoff --format json                  # same data, machine-readable
spine handoff --out fixes.md --crop          # also writes fixes-crops/<tile>.png, 400x300 around each pin
spine handoff --include-flagged              # add pending screens with automatic findings
spine handoff --pr 42                        # post or update one comment on pull request 42
```

Each screen lists route, state, viewport, theme, screenshot path, your note, the pinned x and y in image pixels, automatic findings and the baseline path when one exists. A pin whose screenshot changed after you placed it is marked **STALE** instead of being dropped, and gets no crop. `--out` follows the same overwrite rule as `report`: pass `--force` to replace a file.

`--pr` needs `gh` installed and logged in. It marks its comment with `<!-- design-spine-handoff -->` and edits that comment on later runs, so a pull request keeps one. It references screenshots by local path and uploads no images.

MCP clients get the same data from `spine_rejections` (read-only, optional `includeFlagged`), and `spine_list_tiles` now includes each tile's `note` and `anchor`.

## Gate CI on approved screens

```bash
spine approve           # approved tiles become baselines
spine diff              # exit 1 when a screen differs from its approved baseline or has none, including faint color shifts
spine diff --strict     # also require full coverage and a person's approval on this run
spine report --out review.html   # portable offline record of what was approved and why
```

In CI, add the action after the step that starts your app, and commit `design-spine.json` and `.design-spine/baselines/`:

```yaml
- run: npm run build && (npm start &) && npx wait-on http://localhost:3000
- uses: forbiddenlink/design-spine@v0.10.0
  with:
    base-url: http://localhost:3000
```

The job fails when any screen changes from its approved baseline. The action writes a pass/fail summary with a table of changed tiles to the job summary, and uploads two artifacts: `design-spine-run` (the captures) and `design-spine-report.html` (one offline HTML file with the screenshots). The summary links the report, and it opens in the browser without a download. In a matrix, artifact names must be unique within a workflow run, so set `name-suffix` to a value that differs per job (for example `name-suffix: ${{ matrix.os }}`); the artifacts become `design-spine-run-<suffix>` and `design-spine-report-<suffix>.html`. Empty keeps the names above. To require the check in branch protection, set `commit-status: "true"` (needs `statuses: write`); it posts `design-spine`, or `design-spine/<suffix>`, as failure, pending ("Review needed: N changed screens") or success. See [docs/USAGE.md](docs/USAGE.md).

To also post that summary on the pull request, set `comment: "true"` and grant the job write access to pull requests. The action keeps one comment, marked `<!-- design-spine -->`, and edits it on each push:

```yaml
permissions:
  contents: read
  pull-requests: write
steps:
  - uses: forbiddenlink/design-spine@v0.10.0
    with:
      comment: "true"
```

Comments are skipped outside `pull_request` events. On pull requests from forks the token is read-only, so the comment step fails without failing the job. The job summary still appears.

### Create baselines in CI (recommended)

Fonts render differently on macOS and Linux, so baselines made on a Mac fail on the runner. You do not need Docker or a Linux machine to fix that. Let the runner capture, then approve the result yourself.

1. Copy [examples/bless-baselines.yml](examples/bless-baselines.yml) to `.github/workflows/` and run **Bless baselines** from the Actions tab. It uses the action with `capture-only: "true"`: it captures every planned screen in the pinned Linux image, uploads the `design-spine-run` artifact, and compares and approves nothing.
2. Download the artifact and unzip it into `.design-spine/runs/` in your checkout. The job summary prints the run id.
3. Review every screen yourself, then promote what you approved, and commit:

```bash
spine review --run <run id>
spine approve --run <run id>
git add design-spine.json .design-spine/baselines && git commit -m "chore: approve baselines"
```

No capture happens on your machine, so the baselines are the runner's pixels and later gate runs match them. Nothing here approves a screen for you: the workflow never writes `review.json` and never touches `.design-spine/baselines/`, and `spine approve` copies only tiles you approved in `spine review`. The same steps accept a changed screen later: download the `design-spine-run` artifact from the failing job, review it, approve it and commit.

If you prefer to capture locally, run `spine capture --docker` and approve that run instead. The first run builds a local image of about 2.6 GB, and amd64 emulation on Apple silicon is slower. See [Matching CI baselines](docs/USAGE.md#matching-ci-baselines).

Upgrading from v0.1.0: that version captured with the runner's own Chromium and fonts. Baselines approved from those runs differ from docker captures, so either approve new baselines from a `--docker` capture, or keep the old behavior with `docker: "false"`.

## Moving from Lost Pixel

Lost Pixel's page shots map onto routes and states:

```bash
npx spine import lost-pixel        # reads lostpixel.config.ts/js, writes design-spine.json
npx spine doctor
npx spine capture --start "npm run start"
```

The import notes anything without an exact equivalent, such as per-page thresholds. Custom shots are not imported. For Storybook shots, run `npx spine plan --storybook <url>` instead.

For the full walkthrough, a config mapping table and the CI swap, see [docs/migrate-from-lost-pixel.md](docs/migrate-from-lost-pixel.md) or the [web version](https://design-spine.vercel.app/lost-pixel.html).

## Use with Claude Code

Design Spine ships as a Claude Code plugin. It adds a skill that runs a check after you change UI, and registers the read-only MCP server (`npx -y design-spine mcp`) so Claude can read the latest run.

```text
/plugin marketplace add forbiddenlink/design-spine
/plugin install design-spine@design-spine
```

Or from your shell:

```bash
claude plugin marketplace add forbiddenlink/design-spine
claude plugin install design-spine@design-spine
```

The skill runs as `/design-spine:design-spine`, and Claude also loads it on its own when you change UI in a project that has `design-spine.json`. The skill never approves screens for you; approval stays in `spine review`. To register only the MCP server, without the plugin, run `claude mcp add spine -- spine mcp`.

## Commands

| Command | What it does |
|---|---|
| `init` | Guided first run: `plan`, `doctor`, then `capture` with the start command from `package.json`; stops at the first problem |
| `demo` | Try it without an app: serves a bundled demo site, captures it before and after a redesign, and opens `review` on the changes. Writes to a temp directory (or `--dir`), approves nothing |
| `plan` | Drafts `design-spine.json` from `app/` or `src/app/`, from any site's sitemap with `--sitemap <url>`, or from a Storybook with `--storybook <url>` |
| `doctor` | Validates the manifest and lists unfinished coverage, without a browser |
| `capture` | Screenshots every route x state x viewport x theme and runs the checks |
| `review` | Local contact sheet for approve, reject and notes |
| `critique` | Optional Claude vision pass through the `claude` CLI |
| `approve` | Promotes approved tiles to baselines |
| `diff` | Compares a run with baselines; `--strict` requires complete approved evidence |
| `report` | Self-contained HTML record of a review |
| `handoff` | Fix brief (Markdown or JSON) from rejected screens and pinned notes; `--pr` posts it as a PR comment |
| `lint` | Ratchet on arbitrary Tailwind values such as `w-[37px]` |
| `status` | Writes `.design-spine/status.json` for dashboards |
| `prune` | Deletes old runs, keeping the newest, `latest` and all baselines |
| `import lost-pixel` | Writes `design-spine.json` from a Lost Pixel config's page shots |
| `mcp` | Read-only MCP server over stdio for agents; see [docs/USAGE.md](docs/USAGE.md#use-from-an-mcp-client) |

Full reference: [docs/USAGE.md](docs/USAGE.md).

## How it compares

| | Design Spine | Chromatic, Percy, Argos | Playwright `toHaveScreenshot` |
|---|---|---|---|
| Screenshots stay on your machine | Yes | No, uploaded to a hosted service | Yes |
| Plans the route x state matrix from your app | Yes | No, captures the stories or tests you write | No |
| Human approval per screenshot | Yes, local review UI | Yes, in the vendor's web app | No, `--update-snapshots` accepts all at once |
| Needs an account | No | Yes | No |
| Pricing | Free, MIT | Free tier of 5,000 screenshots a month on each, then paid plans billed by monthly screenshot allowance plus per-screenshot overage | Free |

Checked 2026-11-15 against each vendor's pages. Chromatic works with Storybook, React Native, Vitest, Playwright and Cypress. Argos is open source (MIT) and its hosted service is the default; the repo ships a Dockerfile and docker-compose.yml, but its docs were not checked for supported self-hosting, so the first row describes the hosted service. Sources by row:

- Pricing, Chromatic: free plan of 5,000 billed snapshots a month, Starter $179 a month with $0.008 per extra snapshot (https://www.chromatic.com/pricing).
- Pricing, Percy: free plan of 5,000 screenshots a month, paid plans billed annually with $0.036 to $0.048 per extra screenshot (https://www.browserstack.com/pricing?product=percy).
- Pricing, Argos: free Hobby plan of 5,000 screenshots a month, Pro $100 a month with 35,000 screenshots and $0.004 per extra screenshot (https://argos-ci.com/pricing).
- Supported tools, Chromatic: https://www.chromatic.com/docs/.
- Open source, Argos: https://github.com/argos-ci/argos.
- Account required: each vendor's free plan is reached by sign-up (https://www.chromatic.com/pricing, https://www.browserstack.com/percy, https://argos-ci.com/pricing).

## Limits

- `plan` reads file routes from the Next.js App Router and Pages Router, SvelteKit (`src/routes`), Astro (`src/pages`) and Nuxt (`pages/` or `app/pages/`). Outside Next.js the draft follows the OS color scheme (`themes.method: "media"`); change it if your app stores the theme elsewhere. For any other framework, `plan --sitemap https://your.site/sitemap.xml` drafts the routes from a sitemap, or write the manifest by hand. `plan --storybook http://localhost:6006` reads Storybook's `index.json` and plans one state per story; story iframes ignore the OS color scheme unless a Storybook theme addon or global reads it, so dark tiles match light ones until you set that up. Tag a story `skip-design-spine` to leave it out.
- Chromium by default; Firefox and WebKit through `--browser` or the manifest's `browsers` list (`npx playwright install firefox webkit`). Tested on macOS, and the test suite runs on Linux in CI. Windows is not verified.
- The CLI runs on Bun. The npm package bundles Bun 1.3.13 for macOS, Linux and Windows on x64 and arm64; other platforms need Bun 1.3.13+ installed. `--docker` also needs Docker and downloads a 2.6 GB image once.

## License

MIT
