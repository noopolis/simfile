# Console Shell

The frame every console mode shares, after the console design study:
compact searchable navigation, a dominant stage with readouts above the
world, a floating details panel and one playback footer.

## Structure

- `ConsoleShell.tsx`: `ConsoleShell` (topbar, navigation, stage, details,
  footer), `ConsoleTopbar`, and `useConsoleNav` (navigation open on wide
  screens, a drawer under 900px).
- `LibraryNav.tsx` with `libraryFilter.ts`: grouped library rows with search,
  an optional open-file row and a recording link at the foot.
- `DetailsPanel.tsx`: the floating panel and its sections and lists.
- `ReplayBar.tsx`: icon transport, labelled scrubber and trailing controls.
- `SpeedMenu.tsx`: the 0.5x to 128x speed popover.
- `icons.tsx`: the stroked line icons.
- Styles live in `../styles-shell.css`; theme tokens in `../styles-base.css`.

## Rules

- The shell owns layout only. Time stays with the replay controls, scene
  state with renderers, records with the stores.
- One floating panel at a time; never add a second persistent sidebar.
- Components import `React` explicitly so `node --test` can render them.
- Named exports only, tests beside files, files under 400 lines.
