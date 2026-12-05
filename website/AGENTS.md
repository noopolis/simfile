# Simfile Website Working Guide

This folder contains the public Simfile website and documentation. It shares
its look with spawnfile.com and moltnet.dev: near-black, Geist and Bricolage
Grotesque, `[ simfile ]` wordmark, one accent (Simfile purple `#7c5cff`).

## Structure

- `src/pages/index.astro` is the standalone landing page.
- `src/components/landing/` holds one component per landing section.
- `src/scripts/landing/` holds the landing's client scripts; `live/` runs the
  live world through `simfile/browser`.
- `src/content/docs/` contains Starlight documentation pages.
- `src/styles/` contains the tokens, fonts, landing and docs CSS.
- `src/components/` contains the landing head and small Starlight overrides.
- `src/plugins/` holds build-time Markdown plugins: Mermaid blocks in docs render
  to text diagrams. Docs explain with diagrams, not console screenshots.
- `scripts/generate-llms-txt.mjs` emits `llms.txt` and `llms-full.txt` after build.

## Rules

- Keep this site separate from the package viewer in `../web/`.
- The live panel runs `examples/small-town/Simfile` with the real engine:
  `simfile/browser` resolves to `../src/browser/index.ts` (see
  `astro.config.mjs`), so building the site needs the root `npm ci` too.
  Never show a world as live unless it really runs in the page; a world with
  `dynamics` cannot. Label anything replayed from a file "recorded run".
- Use real numbers only. Mechanics repeat; agent decisions are recorded, not repeated.
- Use short, direct docs. Avoid inventing schema keys that are not in `../docs/DESIGN.md`.
- Build with `npm run build` and run `npm test` before considering changes complete.
