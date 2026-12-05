# Live World Panel Guide

Runs `examples/small-town/Simfile` in the page with the real engine and
draws it. No second engine and no recorded data: every frame comes from
`createBrowserWorld(...).step()`.

- `example.ts` imports the example's Simfile and its map file
  (`town.geojson`); the map reaches the engine through the `files` option.
- `geometry.ts` reads the network, lines, bodies and place positions with the
  engine's own parser, and builds the same street plan the console draws.
- `world.ts` keeps one session, stores each stepped tick as a frame, and
  derives walker and body motion from samples and events.
- `draw.ts` draws a frame with the shared city-plan renderer
  (`../../../../../src/plan-map/`), adds walkers (resting ones in their
  place's floor plan) and the trams (articulated along their line's track),
  and hit-tests clicks.
- `causes.ts` describes events and follows recorded `cause_event_ids` only.
- `panel.ts` wires the DOM: play, pause, scrubber, new seed, the activity
  bars (one per stepped tick, click to seek) and the event card with its
  recorded causes.

Run `npm test` in `website/` for the tests beside these files.
