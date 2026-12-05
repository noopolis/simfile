# Live World Panel Guide

Runs `examples/tram-street/Simfile` in the page with the real engine and
draws it. No second engine and no recorded data: every frame comes from
`createBrowserWorld(...).step()`.

- `geometry.ts` reads the network, lines, bodies and place positions with the
  engine's own parser.
- `world.ts` keeps one session, stores each stepped tick as a frame, and
  derives walker and body motion from samples and events.
- `draw.ts` draws a frame on a 2D canvas and hit-tests clicks.
- `causes.ts` describes events and follows recorded `cause_event_ids` only.
- `panel.ts` wires the DOM: play, pause, scrubber, new seed, the activity
  bars (one per stepped tick, click to seek) and the event card with its
  recorded causes.

Run `npm test` in `website/` for the tests beside these files.
