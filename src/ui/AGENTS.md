# Simfile UI Primitives (`simfile/ui`)

Framework-agnostic, browser-safe TypeScript UI tokens, a six-slot floating HUD host,
and composable visual primitives for Simfile viewer extensions and custom consoles.

## Structure

- `tokens.ts`: Canonical design tokens, SVG icons, and shared floating HUD stylesheet.
- `types.ts`: Strict TypeScript interfaces for scenes, overlays, controls, and layouts.
- `hud.ts`: soft glass HUD host with the world view slots: `toolbox` top left
  (title, fixed-width metric tiles with deltas, legend, tools), `edit` top right
  (reserved for the host's editing action), `location` top center, `view` bottom
  center (camera mode and layers), `zoom` bottom left, `playback` bottom right.
  Docks keep a fixed width so changing numbers never resize them.
- `hud-controls.ts`: control rendering and the control signature shared by every slot.
- `field2d.ts`: Continuous 2D spatial arena (`Field2D`).
- `field3d.ts`: Continuous 3D spatial arena (`Field3D`).
- `grid2d.ts`: Discrete 2D cellular grid (`Grid2D`).
- `series.ts`: Synchronized multi-panel time series (`SeriesPlot`).
- `bars.ts`: Categorical distribution bar chart (`DistributionBars`).
- `graph.ts`: Directed network graph with nested composite boundary boxes (`NetworkGraph`).
- `layout.ts`: Nestable blueprint layout containers (`SplitView`, `GridLayout`).
- `index.ts`: Barrel re-exporting named public APIs.

## Rules

- Keep every module 100% domain-agnostic. Domain artwork (ants, flocks, blobs, cities)
  belongs in project plugins, never here.
- Zero React or Node built-in imports. Every file must stay browser-safe and under 400 lines.
- Named exports only. Keep tests beside source files (`*.test.ts`).
