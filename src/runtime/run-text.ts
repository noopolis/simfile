/** About a megabyte: the size of each piece a run record artifact is written or handed back in. */
export const RECORD_CHUNK = 1 << 20;

/**
 * The text of `JSON.stringify(value, null, 2)` and a newline, in parts: one per element of the
 * object's top-level arrays, so no artifact is ever built whole as one string.
 */
export const prettyJsonParts = function* (value: Record<string, unknown>): Generator<string> {
  const nested = (item: unknown, indent: string) => JSON.stringify(item, null, 2).replace(/\n/gu, `\n${indent}`);
  const entries = Object.entries(value).filter(([, item]) => item !== undefined && typeof item !== "function");
  if (entries.length === 0) {
    yield "{}\n";
    return;
  }
  yield "{\n";
  for (const [index, [key, item]] of entries.entries()) {
    yield `  ${JSON.stringify(key)}: `;
    if (Array.isArray(item) && item.length > 0) {
      yield "[\n";
      for (const [at, element] of item.entries()) yield `    ${element === undefined ? "null" : nested(element, "    ")}${at < item.length - 1 ? "," : ""}\n`;
      yield "  ]";
    } else yield nested(item, "  ");
    yield index < entries.length - 1 ? ",\n" : "\n";
  }
  yield "}\n";
};

/** Joins parts into pieces of at least `size` characters (the last may be shorter). */
export const chunkText = function* (parts: Iterable<string>, size = RECORD_CHUNK): Generator<string> {
  let buffer = "";
  for (const part of parts) {
    buffer += part;
    if (buffer.length >= size) {
      yield buffer;
      buffer = "";
    }
  }
  if (buffer) yield buffer;
};
