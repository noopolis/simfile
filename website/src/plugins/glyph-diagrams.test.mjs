import assert from 'node:assert/strict';
import { test } from 'node:test';
import { remarkGlyphDiagrams, renderDiagram } from './glyph-diagrams.mjs';

const SOURCE = 'flowchart LR\n  seed["private memory"] --> room["room"]\n  room --> report["report"]';

test('renders a Mermaid flowchart to classed text layouts with no inline colors', async () => {
  const html = await renderDiagram(SOURCE);
  assert.match(html, /^<figure class="glyph-diagram" id="glyph-[0-9a-f]{10}"/);
  assert.match(html, /<pre data-columns="\d+"/);
  assert.match(html, /class="g-frame"/);
  assert.match(html, /class="g-label">room</);
  assert.match(html, /class="g-edge"/);
  assert.doesNotMatch(html, /style="color:/);
  assert.doesNotMatch(html, /<script/);
});

test('replaces only mermaid pre blocks in a Markdown tree', async () => {
  const diagram = { type: 'html', value: `<pre class="mermaid">\n${SOURCE.replace('-->', '--&gt;')}\n</pre>` };
  const other = { type: 'html', value: '<pre>plain</pre>' };
  await remarkGlyphDiagrams()({ type: 'root', children: [diagram, other] });
  assert.match(diagram.value, /^<figure class="glyph-diagram"/);
  assert.equal(other.value, '<pre>plain</pre>');
});
