# Development Script Guide

This folder contains bounded repository-development entrypoints. Scripts may
prepare isolated state beneath ignored repository directories, but they must
not infer sibling checkouts, global package installations, remote targets, or
credentials.

- Keep source/package inputs explicit and validate physical paths before use.
- Install external developer tools into `.simfile-dev/`, never `node_modules/`
  or another repository's dependency graph.
- Run the Simfile-owned, generic public-CLI capability preflight before
  lifecycle or Docker mutation. Never require a Simfile-specific Spawnfile
  profile or receipt.
- Prefer versioned JSON receipts so tests and documentation can make exact
  claims about what a setup proves.
- Every loop, poll, and subprocess wait must have a finite end condition.
- Maintained scripts are strict TypeScript sources. Local source-only tools may
  run with Node's native `--experimental-strip-types`; package scripts and
  installed-package checks must use emitted JavaScript under `dist/scripts/`.
- `spawnfile-development.ts` dispatches setup/check/status; its context and
  install transaction live in `spawnfile-development-context.ts` and
  `spawnfile-development-setup.ts`.
- `spawnfile-composed-smoke.ts` must prove the selected endpoint is local via
  `spawnfile-local-endpoint.ts` before it starts the built Simfile CLI.
- `cohort-benchmark.ts` measures two simulated days (past two midnights) of the cohort benchmark
  world through the CLI writer and `simfile/browser`, each in a fresh process,
  and prints one JSON row per run; its run directories live under ignored
  `.simfile-dev/cohort-benchmark/` and are removed after.
