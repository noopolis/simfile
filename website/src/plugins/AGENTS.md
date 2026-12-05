# Website Plugins Guide

Build-time Markdown plugins wired in `astro.config.mjs`.

- `glyph-diagrams.mjs`: renders `<pre class="mermaid">` blocks in docs pages to
  glyphcss text (`@glyphcss/diagrams`, a dev dependency) at build time. No
  client script ships. Colors map to `.g-frame`, `.g-label` and `.g-edge` in
  `src/styles/custom.css` (frames in Simfile purple); an unmapped glyphcss color,
  or a layout that drops a label or edge, fails the build instead of shipping.
- Each diagram is laid out at every width in `DIAGRAM_BUDGETS`; container queries
  show the widest that fits, so it reflows from desktop to phone. Check the built
  page at desktop and phone width after editing one, since glyphcss may wrap
  labels, flip orientation or break a long word in a narrow box.
- Docs explain with diagrams, not console screenshots. Keep a screenshot only
  when it plainly shows what its paragraph says. One diagram per page at most.
