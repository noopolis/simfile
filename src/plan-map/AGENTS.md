# Plan Map

The city-plan renderer shared by the console's light map (`web/src/viewer/lightMap/`)
and the live panel on simfile.org (`website/src/scripts/landing/live/`). Both
import it by relative path; it is not a package entry. It draws a street network
the way a dark web map does, after studying CARTO Dark Matter, OpenFreeMap dark
and the Apple and Google night styles.

## Structure

- `geometry.ts`: pure. Points, segments, oriented boxes, distances, the
  separating-axis overlap test and a seeded generator.
- `faces.ts`: pure. A planar graph from street segments (crossings split) and
  its bounded faces; `deriveBlocks` adds the map frame so outer land is a block.
- `projection.ts`: pure. Plan metres (x right, y down) to CSS pixels, fit,
  pixel snapping, the scale bar step and zoom-scaled label sizes.
- `labels.ts`: pure. The one collision pass every name goes through, still
  and moving: priorities (selected > places > stops > streets > vehicles >
  walkers), spots around a mark and along a street piece, greedy placement
  over rotated outlines on a grid; upright text; stop names.
- `sites.ts`: pure. Where buildings may stand (a uniform grid of keep-outs)
  and the seeded generic buildings lining each street.
- `layout.ts`: pure. `buildPlanMap` turns a `ViewerPlan`-shaped input into
  roads, door and plaza paths, blocks, place footprints with their floor
  plans, plazas (a square fills the block it stands in), generic buildings,
  track legs, shared platforms and street-name runs.
- `places.ts`: pure. Place footprints sized by use, square plazas, and the
  frame that sets a floor plan on the map with its entrance facing the door.
- `floorplan.ts` and `furnish.ts`: pure. A place's use read from its declared
  `kind` only (room is a building, square is open ground; names never decide),
  a neutral footprint size seeded from its id, and a seeded plan: a hall and two
  or three rooms chosen by footprint area, doors that reach every room from the
  entrance, and trees on a square. No furniture is guessed. Presentation only:
  a world declares no rooms.
- `track.ts`: pure. A line's legs as one track path with arc length;
  vehicles are placed by distance along it, each articulated section with
  both ends on the rails, so they bend with curves and never flip.
- `style.ts`: the dark palette. The family accent is the transit line only.
- `draw.ts`: Canvas 2D. Land, blocks, sidewalks, plazas, buildings, track bed,
  cased streets, dashed paths, rails with sleepers and platforms; the still
  names of a view (`planLabels`) and `drawLabelPass`, which places them with
  the moving marks' names each frame and draws the winners.
- `floorplan-draw.ts`: Canvas 2D. Floors, walls and door gaps
  as the zoom allows, trees on squares, and room names for the
  label pass (lowest priority).
- `marks.ts`: Canvas 2D. Vehicles at true size (articulated along the track
  when they run on a line), walker dots with halos,
  selection rings, scale bar, north arrow, and `PlanMapBase`, which caches the
  still map per view so playback draws one image plus the moving marks.

## Rules

- Browser-safe: no Node builtins, no DOM beyond the canvas handed in.
- Draw only what the plan records; generic buildings are decoration, seeded
  from the network so the same map always draws the same city, and never
  hit-tested.
- Keep the pure modules tested beside them. Named exports only, files under
  400 lines.
