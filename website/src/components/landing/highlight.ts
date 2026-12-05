// Tiny build-time YAML highlighter for the landing's Simfile. Output is HTML for
// `set:html`; input is escaped first. Keys muted, punctuation and comments dim.

const escape = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const yamlLine = (src: string): string => {
  const hash = src.search(/(^|\s)#/);
  const code = hash >= 0 ? src.slice(0, hash) : src;
  const comment = hash >= 0 ? src.slice(hash) : '';
  return escape(code)
    .replace(/([{}\[\],]+|^(\s*)-(?= ))/gm, (m) => `<span class="p">${m}</span>`)
    .replace(/([A-Za-z_][\w-]*):(?=\s|$)/gm, '<span class="k">$1:</span>')
    + (comment ? `<span class="c">${escape(comment)}</span>` : '');
};

// Shell transcript: `$` prompts dim, output lines muted.
export const shell = (src: string): string =>
  escape(src)
    .split('\n')
    .map((line) => (line.startsWith('$ ') ? `<span class="p">$</span>${line.slice(1)}` : `<span class="out">${line}</span>`))
    .join('\n');

// One line of a JSON map file: keys muted, punctuation dim, values as they are.
export const jsonLine = (src: string): string =>
  escape(src)
    .replace(/("[^"]*")(\s*:)|([{}\[\],:])/g, (m, key: string | undefined, colon: string | undefined, punct: string | undefined) =>
      key ? `<span class="k">${key}</span><span class="p">${colon}</span>` : `<span class="p">${punct}</span>`);
