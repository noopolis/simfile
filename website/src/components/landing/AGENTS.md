# Landing Components Guide

One component per landing section, in page order: `LandingNav`, `Hero` (with
`Cta` and `LivePanel`), `Different`, `Why`, `Built`, `Family`, `LandingFooter`.

- `LivePanel.astro` renders the live world card: the example Simfile with line
  numbers beside the map canvas, the activity strip (one bar per tick) and the
  event card that `scripts/landing/live/` fills.
- `Different.astro` puts a small piece of a real run beside each claim: a seed
  comparison, a recorded cause chain, a probe readout and the example agent
  room. The numbers come from `scripts/landing/facts.ts` at build time.
- `highlight.ts` is the build-time YAML and shell highlighter.
- Copy stays short and true: real numbers, no feature the engine lacks.
