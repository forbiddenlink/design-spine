---
name: design-spine
updated: 2026-11-16
colors:
  shared:
    light: { ink: "#141414", grey: "#63635e", rule: "#e3e3de", film: "#0a0a0a", pencil: "#d42a20", edge: "#f2a531", mark: "#b94713", code-bg: "#f1f1ec" }
    dark:  { ink: "#eef0e8", grey: "#adb5a7", rule: "#3a4438", film: "#0a0a0a", pencil: "#ff6b5e", edge: "#f2a531", mark: "#ffac7c", code-bg: "#202620" }
  site:
    light: { paper: "#ffffff" }
    dark:  { paper: "#171b18" }
  review-app:
    light: { bg: "#f4f4ef", surface: "#ffffff", ok: "#25633f", bad: "#b3261e", warn: "#785411", focus: "#b94713" }
    dark:  { bg: "#171b18", surface: "#202620", ok: "#8fdaac", bad: "#ffaaa4", warn: "#ead08a", focus: "#ffac7c" }
typography:
  family: "Site: Sora variable (weight 100-800), self-hosted. Review app: Archivo variable, embedded in the binary."
  notes: "Caveat Brush, site only, for pencil notes"
  mono: "ui-monospace, SFMono-Regular, Menlo, Consolas"
  display: { weight: 800, tracking: "-0.045em", line-height: 1 }
  section: { weight: 700, tracking: "-0.04em" }
  brand: { weight: 700, tracking: "-0.03em" }
  frame-label: { weight: 600, size: 12px, width: "70%", tracking: 0.08em, case: upper }
rounded: { default: 4px, frame: 0 }
spacing: { measure: 66ch }
components: [film-strip header, framed thumbnail, frame label, pencil mark, contact sheet, stat row]
---

# Design Spine design system

Snapshot as of 2026-11-16. Two surfaces share this system: the website in `site/` and the
local review app in `src/ui/`. The shared tokens are declared in both files, because the
site deploys alone and the review app ships inside the npm package.
`tests/design-tokens.test.ts` fails when the two copies drift.

## Overview

The product photographs every screen of an app and asks a person to approve or reject each
one. The design borrows from a photographer's contact sheet: strips of film, frames with
orange edge printing, and a red grease pencil that circles the keepers and crosses out the
rejects. That metaphor is the identity. Use it where it explains the product, and nowhere
else.

- **Website (Persuade):** full commitment. Large condensed display type, a real contact
  sheet as the hero, pencil marks that draw themselves.
- **Review app (Operate):** restraint. The film appears as a frame around each screenshot and
  as a sprocket strip under the header. The work area stays calm paper so a person can review
  hundreds of screens without fatigue.

## Colors

- `ink` on `paper` or `bg` for all reading text. `grey` for secondary text, `rule` for lines.
- `film` is near-black in both themes. It is the material of a strip, not a theme color, so
  it does not invert in dark mode.
- `edge` (film-edge orange) labels frames and marks the one primary action. Use it on
  `film`, never as text on paper: the contrast is too low.
- `mark` is the accent on paper: progress, the flagged count, links.
- `pencil` means a human decision against the screen: rejected tiles, the reject mark.
- `ok`, `bad` and `warn` are status colors in the review app only. Approval stays green
  because people read it faster than any metaphor.

## Typography

The site sets everything in Sora (OFL, self-hosted) with Caveat Brush for pencil notes. Archivo
stays in the review app only, because the site no longer shares it with link-bio.

- Display and h1 (site): Sora 800, -0.045em tracking, leading 1.0.
- Numerals in stat rows: weight 850 at width 70%, tabular figures.
- Frame labels (viewport, theme, status above a thumbnail): weight 600, 12px, uppercase,
  0.1em tracking. This is the edge printing on the film.
- Body: Sora 400 on the site, Archivo 400 in the review app. The site uses 16px; the review app uses 15px (14px below 700px wide). Nothing in the review
  app goes below 12px, because reviewers read it for long stretches.
- Mono for routes, run ids, keyboard hints and code.

## Layout

- The site keeps prose to a 66ch measure.
- The review app is a sidebar route index plus a main column capped at 1800px.
- Thumbnails sit in an auto-fill grid with a 340px minimum. Thumbnail height is
  `clamp(320px, 46vh, 560px)` so a screenshot is big enough to judge without opening it.
- Captures 1000px wide or more span two grid columns above 1100px, so desktop text stays legible.
- Secondary filters sit behind the Filters button at every width. They open on load when a
  filter is already active, so a shared URL never hides its own state.
- When every tile is reviewed, a callout names the next command (`npx spine approve`).

## Elevation and depth

No shadows for depth. Hierarchy comes from the film frame, rules and type weight. The
inspector dialog uses a scrim, not a shadow.

## Shapes

- 4px radius on controls, cards and inputs.
- 0 radius on anything that is film: frames, strips, the header.
- Sprocket holes are a repeating linear gradient, 8px holes on a 16px pitch.

## Components

- **Film-strip header (review app):** `film` background, white brand, `edge` label, one
  `edge` primary button, sprocket row along the bottom.
- **Site film strips:** the working "Try a review" example is itself a film strip under the
  headline, so the product is on screen in the first view. The site header stays a plain logo
  and text nav.
- **Framed thumbnail:** a 6px `film` border around the screenshot, no radius.
- **Tile:** surface card, frame label row, framed thumbnail, status. Approved adds a 4px `ok`
  top rule; rejected adds a 4px `pencil` top rule.
- **Contact sheet view:** tiles become frames on a continuous strip; the pencil circles
  approved frames and crosses out rejected ones.
- **Route heading:** mono route with a 4px `edge` bar.

## Do's and don'ts

- Do keep the review app's work area on paper. The film is a frame, not a background.
- Do put status in text as well as color (`PENDING`, `Checks clear`).
- Do respect `prefers-reduced-motion` for every pencil or strip animation.
- Don't add a second typeface to the review app.
- Don't use `edge` orange for text on light backgrounds.
- Don't change a shared token in one file only; the token test will fail.
