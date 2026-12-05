// The Simfile mark as inline SVG so it can animate. The still mark is the same drawing as
// public/brand/simfile-mark.svg (the favicon source); keep them in step. Styles: styles/seed-mark.css.
const STEMS = [
  ['n', 15, 8, 2, 3],
  ['e', 21, 15, 2, 2],
  ['s', 15, 21, 2, 3],
  ['w', 9, 15, 2, 2],
] as const;
// Each dot starts at the inner end of its stem and steps outward.
const DOTS = [['n', 15, 9], ['e', 21, 15], ['s', 15, 21], ['w', 9, 15]] as const;

export function seedMarkSvg({ running = false, size = 16 }: { running?: boolean; size?: number } = {}): string {
  const stems = STEMS.map(([id, x, y, w, h]) =>
    `<rect class="sm-stem sm-${id}" x="${x}" y="${y}" width="${w}" height="${h}" fill="#7c5cff"/>` +
    `<rect class="sm-flash sm-${id}" x="${x}" y="${y}" width="${w}" height="${h}" fill="#f2f2f4"/>`).join('');
  const dots = DOTS.map(([id, x, y]) =>
    `<rect class="sm-dot sm-${id}" x="${x}" y="${y}" width="2" height="2" fill="#f2f2f4"/>`).join('');
  return `<svg class="seed-mark${running ? ' is-running' : ''}" width="${size}" height="${size}" viewBox="0 0 32 32" shape-rendering="crispEdges" aria-hidden="true">` +
    '<path d="M4 5H10V8H7V24H10V27H4ZM28 5H22V8H25V24H22V27H28Z" fill="#f2f2f4"/>' +
    `${stems}${dots}` +
    '<rect class="sm-seed" x="13" y="13" width="6" height="6" fill="#7c5cff"/>' +
    '<rect class="sm-pulse" x="13" y="13" width="6" height="6" fill="#f2f2f4"/></svg>';
}
