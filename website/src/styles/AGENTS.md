# Website Styles Guide

Site-wide CSS only.

- `tokens.css`: palette and fonts, shared by the landing page and the docs.
  Neutral base; Simfile purple (`--sig`) only for marks, selections and the live world.
- `fonts.css`: self-hosted font faces (files in `public/fonts/`) and width-matched
  fallbacks. Do not load fonts from another host.
- `custom.css`: Starlight docs theme built on the tokens.
- `landing.css`: entry for the landing page; imports the `landing-*.css` files.
- `landing-base.css`: nav, headings, buttons, the `[ ]` bracket frame, footer, toast.
- `landing-hero.css`: the first screen. `landing-panel.css`: the live world panel.
- `landing-sections.css`: the sections below the hero and their narrow layouts.

Keep files under 400 lines and the palette small.
