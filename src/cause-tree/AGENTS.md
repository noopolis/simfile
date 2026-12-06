# Cause Tree

The recorded cause traversal shared by the console (`web/src/viewer/`) and the
live panel on simfile.org (`website/src/scripts/landing/live/`). Both import it
by relative path; it is not a package entry.

- `causeTree.ts`: pure. An event and every event its recorded cause ids lead
  to, depth first, each once. A branch cut by the depth or size limit counts as
  `truncated`; a cause id the record lacks counts as `withheld`. Both are
  shown, never dropped silently.

## Rules

- Browser-safe: no Node builtins, no DOM.
- Only recorded links are followed; nothing infers a cause.
- Tests beside the file. Named exports only, files under 400 lines.
