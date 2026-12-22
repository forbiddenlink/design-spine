---
name: design-spine
description: Use after changing UI in a Next.js app that has design-spine.json, or when asked to check screens, states, dark mode, mobile layout, or visual regressions. Captures every affected route x state x width x theme with Design Spine, reads the automatic findings, looks at flagged screenshots, and hands the contact sheet to the human for approval. Never approves on the human's behalf.
---

# Design Spine check

Run this after a UI change, before saying the change is done.

1. Confirm the app is running and note its URL. If `design-spine.json` is missing, run `spine plan` and show the user the drafted routes.
2. Capture only what the change touched:
   ```bash
   spine capture --routes /changed,/routes
   ```
   Exit 1 means at least one tile failed to capture. Read the error before retrying.
3. Read the findings. `capture` prints each flagged tile with its reasons, for example `horizontal overflow from div.banner (600px wide)`. For the full record:
   ```bash
   jq -r '.tiles[] | select(.error or .overflowX or (.consoleErrors|length>0) or (.pageErrors|length>0) or .blankRegions.count>0 or (.brokenImages|length>0) or (.warnings|length>0)) | .id' .design-spine/latest/run.json
   ```
4. Open every flagged PNG in `.design-spine/latest/` and look at it. A finding is a hypothesis; confirm it by eye before fixing anything.
5. Fix what is real, recapture the same routes, and repeat until the flagged list holds only findings you can explain.
6. If the repo has baselines, compare against them. The pixel diff is cheap, so run it before any vision pass:
   ```bash
   spine diff --json --allow-new
   ```
   Each failing row has a `box` with the changed area and a `diffImage`. Open the diff image for every `CHANGED` or `subtle` row and decide whether the change was intended. The MCP tool `spine_changed_tiles` returns the same rows.
7. Optional second opinion, only on what moved or was flagged: `spine critique --only-changed --limit 8` after a diff, or `spine critique --only-flagged --limit 8` without baselines.
8. Tell the user to run `spine review` and approve or reject the tiles. Do not run `spine approve`, edit `review.json`, or raise a diff threshold to make a gate pass. Approval is the human's record.
9. After the human rejects tiles, read their notes with `spine handoff --format json` and fix the tiles. Then check whether the same kind of defect was rejected before:
   ```bash
   jq -r 'input_filename as $f | .tiles | to_entries[] | select(.value.decision=="reject") | "\($f)\t\(.key)\t\(.value.note)"' .design-spine/runs/*/review.json
   ```
   If it was, the design rules are missing something. Propose one rule, one line long, with the two rejections as evidence. Add it to `public/design-system.txt` (or `DESIGN.md` if the repo has no such file) only after the human approves the wording. If a script can test the rule, propose the check as well.

## Gotchas

- `capture` skips states marked `todo`. Run `spine doctor` to see what is still not capturable, and say so in your report instead of calling coverage complete.
- A `--routes` capture becomes `latest` with only those routes. Before handing review to the human, run a full `spine capture` so the contact sheet covers everything.
- Approving a flagged tile needs a note. If a finding is acceptable, say why in your report so the human can write it; do not write the note for them.
- `spine diff` fails on `subtle` results: a faint color shift the per-pixel tolerance hid. Treat it as a real change.
- A fixed-overlay warning usually means a cookie banner. Dismiss it with an `initScripts` localStorage entry or a `steps` click in the manifest, not by hiding it in CSS.
- A warning about a fixed element that is a permanent bottom bar means content is hidden behind it. Set `capture.bottomBars` to `"page-end"` in the manifest; the baselines then need a new review.
