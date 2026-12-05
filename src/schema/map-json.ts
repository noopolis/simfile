/** Where a JSON text repeats a key inside one object, which `JSON.parse` lets pass with the last value winning. */
export interface DuplicateKey {
  /** Path of the object holding the key, as keys and array indices. */
  readonly path: (string | number)[];
  readonly key: string;
}

interface Frame {
  readonly path: (string | number)[];
  /** Keys seen so far in an object; null for an array. */
  readonly keys: Set<string> | null;
  /** The current key of an object, or the current index of an array. */
  at: string | number;
}

const isSpace = (char: string | undefined): boolean => char === " " || char === "\t" || char === "\n" || char === "\r";

/** Index of the quote that closes the string opening at `start`. */
const stringEnd = (text: string, start: number): number => {
  let i = start + 1;
  while (text[i] !== "\"") i += text[i] === "\\" ? 2 : 1;
  return i;
};

/**
 * Finds the first key repeated within one object of a JSON text. The text must already
 * parse as JSON; keys compare after unescaping, so "a" and "a" are one key.
 */
export const findDuplicateKey = (text: string): DuplicateKey | undefined => {
  const stack: Frame[] = [];
  for (let i = 0; i < text.length; i++) {
    const char = text[i]!;
    const top = stack[stack.length - 1];
    if (char === "\"") {
      const end = stringEnd(text, i);
      let next = end + 1;
      while (isSpace(text[next])) next++;
      if (top?.keys && text[next] === ":") {
        const key = JSON.parse(text.slice(i, end + 1)) as string;
        if (top.keys.has(key)) return { path: top.path, key };
        top.keys.add(key);
        top.at = key;
      }
      i = end;
    } else if (char === "{" || char === "[") {
      stack.push({ path: top ? [...top.path, top.at] : [], keys: char === "{" ? new Set() : null, at: 0 });
    } else if (char === "}" || char === "]") {
      stack.pop();
    } else if (char === "," && top && !top.keys) {
      top.at = (top.at as number) + 1;
    }
  }
  return undefined;
};
