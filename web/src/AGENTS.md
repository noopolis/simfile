# Simfile Viewer App

The Vite and React app served by `simfile view`. `main.tsx` picks the console
for world or live replay (`viewer/App.tsx`) or for run replay from
`/api/state.mode`.

- `viewer/`: the consoles, panes and map stage.
- `shell/`: the console frame shared by every mode: topbar, library
  navigation, floating details, playback footer.
- `chrome/`: global run-replay chrome around the map and portal panes.
- `portals/`: placeless-scope portals for run replay.
- `store/`: the single external store the run-replay viewer reads.
- `styles*.css`: shared styles, split by area (`styles-shell.css` for the
  frame, `styles-stage.css` for the map and its readouts).

Each subfolder has its own guide. Follow `docs/VIEW_DESIGN.md` and
`docs/VIEW_STYLEGUIDE.md`. Named exports only, tests beside the files they
cover, files under 400 lines.
