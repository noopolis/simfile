import { closeSync, openSync, readSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";

import type { RunRecordStreamFile } from "./run-record-stream.js";
import { RECORD_CHUNK, type RecordSpool } from "./run-text.js";

/** A spool in a scratch file beside the record, made on its first megabyte: text is buffered, then appended. */
export class FileSpool implements RecordSpool {
  #fd: number | undefined;
  #buffer = "";
  constructor(readonly path: string) {}
  write(text: string): void {
    this.#buffer += text;
    if (this.#buffer.length >= RECORD_CHUNK) this.#flush();
  }
  #flush(): void {
    if (!this.#buffer) return;
    this.#fd ??= openSync(this.path, "w");
    writeSync(this.#fd, this.#buffer, null, "utf8");
    this.#buffer = "";
  }
  /** Appends everything written to file `out`, a megabyte at a time, and removes the scratch file. */
  drainInto(out: number): void {
    if (this.#fd === undefined) {
      if (this.#buffer) writeSync(out, this.#buffer, null, "utf8");
      this.#buffer = "";
      return;
    }
    this.#flush();
    closeSync(this.#fd);
    const input = openSync(this.path, "r");
    try {
      const piece = Buffer.alloc(RECORD_CHUNK);
      for (let read = readSync(input, piece); read > 0; read = readSync(input, piece)) writeSync(out, piece, 0, read);
    } finally {
      closeSync(input);
      unlinkSync(this.path);
    }
  }
}

/** Spools numbered in a run's output directory, under names no record file takes. */
export const fileSpools = (outDir: string): (() => FileSpool) => {
  let count = 0;
  return () => new FileSpool(join(outDir, `.record-spool-${count++}.part`));
};

/** Writes one record file from its literal parts and spools, never holding it whole. */
export const writeRecordFile = (outDir: string, file: RunRecordStreamFile<FileSpool>): string => {
  const path = join(outDir, file.path);
  const out = openSync(path, "w");
  try {
    for (const part of file.parts) {
      if (typeof part === "string") writeSync(out, part, null, "utf8");
      else part.drainInto(out);
    }
  } finally {
    closeSync(out);
  }
  return path;
};
