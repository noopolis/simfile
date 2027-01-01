/** About a megabyte: the size of each piece a run record artifact is written or handed back in. */
export const RECORD_CHUNK = 1 << 20;

const nested = (item: unknown, indent: string) => JSON.stringify(item, null, 2).replace(/\n/gu, `\n${indent}`);

/** Where a host keeps text written while a run steps, to read back once, in order, when the record is assembled. */
export interface RecordSpool {
  write(text: string): void;
}

/**
 * A top-level array of a pretty JSON artifact written element by element into a spool as the run steps:
 * each element as `prettyJsonParts` prints it, the comma after it written once the next one arrives.
 */
export class StreamedArray<S extends RecordSpool> {
  #pending: string | undefined;
  #count = 0;
  constructor(readonly spool: S) {}
  get count(): number {
    return this.#count;
  }
  push(element: unknown): void {
    if (this.#pending !== undefined) this.spool.write(`${this.#pending},\n`);
    this.#pending = `    ${element === undefined ? "null" : nested(element, "    ")}`;
    this.#count += 1;
  }
  /** Writes the last element; the array takes no more. */
  close(): void {
    if (this.#pending !== undefined) this.spool.write(`${this.#pending}\n`);
    this.#pending = undefined;
  }
}

/**
 * The text of `JSON.stringify(value, null, 2)` and a newline, in parts: one per element of the
 * object's top-level arrays, so no artifact is ever built whole as one string. A `StreamedArray`
 * value yields its spool, which holds that array's elements.
 */
export const prettyJsonParts = function* <S extends RecordSpool = never>(value: Record<string, unknown>): Generator<string | S> {
  const entries = Object.entries(value).filter(([, item]) => item !== undefined && typeof item !== "function");
  if (entries.length === 0) {
    yield "{}\n";
    return;
  }
  yield "{\n";
  for (const [index, [key, item]] of entries.entries()) {
    yield `  ${JSON.stringify(key)}: `;
    if (item instanceof StreamedArray) {
      if (item.count > 0) {
        yield "[\n";
        yield item.spool as S;
        yield "  ]";
      } else yield "[]";
    } else if (Array.isArray(item) && item.length > 0) {
      yield "[\n";
      for (const [at, element] of item.entries()) yield `    ${element === undefined ? "null" : nested(element, "    ")}${at < item.length - 1 ? "," : ""}\n`;
      yield "  ]";
    } else yield nested(item, "  ");
    yield index < entries.length - 1 ? ",\n" : "\n";
  }
  yield "}\n";
};

/** A spool that keeps its text in memory, in pieces of about a megabyte. */
export class MemorySpool implements RecordSpool {
  readonly chunks: string[] = [];
  #buffer = "";
  write(text: string): void {
    this.#buffer += text;
    if (this.#buffer.length >= RECORD_CHUNK) {
      this.chunks.push(this.#buffer);
      this.#buffer = "";
    }
  }
  /** Every piece written, the last one included. */
  pieces(): string[] {
    if (this.#buffer) {
      this.chunks.push(this.#buffer);
      this.#buffer = "";
    }
    return this.chunks;
  }
}
