# Light Map

The console's built-in world map. It draws when no viewer extension matches
the frame: a top-down Canvas 2D view of places, streets, walkers and bodies,
fed only by data the console already loaded (`worldModel.ts` output and the
trace's spatial samples).

## Structure

- `lightScene.ts`: pure. Builds the static scene (places, streets, bounds)
  once per world and places walkers and bodies at a tick. Resting walkers sit
  on stable slots inside their place; walkers in transit follow their street;
  sampled objects keep their recorded positions; non-agent objects are bodies.
- `lightCamera.ts`: pure. Fit, pan, pointer-anchored zoom, screen/world
  conversion and the backdrop grid step. World y points up.
- `lightHitTest.ts`: pure. Finds the walker, body or place under a point from
  the screen targets the last draw recorded, and which node a click selects.
- `lightPalette.ts`: console theme tokens (read from CSS) and the separate
  data palettes for walkers and bodies.
- `lightDraw.ts`: draws one moment and returns the hit targets.
- `lightController.ts`: owns one canvas: device pixel ratio sizing, one
  coalesced animation frame per change, pointer pan, wheel zoom, hover and
  click. It never advances time.
- `LightMap.tsx`: React wrapper with the metrics, controls and legend readouts.

## Rules

- Never invent motion: positions come from samples, presence and transit.
- Keep the pure modules free of DOM access so they stay unit-tested.
- Above `chipActorLimit` walkers, marks batch into plain dots.
- Named exports only, tests beside files, files under 400 lines.
