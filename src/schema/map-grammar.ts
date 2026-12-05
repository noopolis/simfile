import { isSimfileIdentifier } from "./identifier.js";

/** One joined pair of a way chain: `-` runs both ways, `>` only from `from` to `to`. */
export interface WayHop {
  readonly from: string;
  readonly to: string;
  readonly oneWay: boolean;
}

const OPERATORS = new Set(["-", ">"]);

/**
 * Reads a way chain such as `oak - market > depot`. Tokens are separated by
 * whitespace; names can contain dashes, so operators need whitespace around them.
 * Throws an Error whose message is the user-facing grammar error.
 */
export const parseWayChain = (text: string): WayHop[] => {
  const tokens = text.trim().split(/\s+/u).filter(Boolean);
  for (const token of tokens) {
    if (!OPERATORS.has(token) && !isSimfileIdentifier(token)) {
      throw new Error(/[->]/u.test(token)
        ? `${JSON.stringify(token)} is not a point name; put spaces around - and >`
        : `${JSON.stringify(token)} is not a point name`);
    }
  }
  if (tokens.length && OPERATORS.has(tokens[0]!)) throw new Error(`a way cannot start with ${tokens[0]}`);
  const hops: WayHop[] = [];
  for (let i = 1; i < tokens.length; i += 2) {
    const operator = tokens[i]!, next = tokens[i + 1];
    if (!OPERATORS.has(operator)) throw new Error(`expected - or > between ${tokens[i - 1]} and ${operator}`);
    if (next === undefined) throw new Error(`expected a point name after ${operator}`);
    if (OPERATORS.has(next)) throw new Error(`expected a point name after ${operator}, not ${next}`);
    hops.push({ from: tokens[i - 1]!, to: next, oneWay: operator === ">" });
  }
  if (!hops.length) {
    throw new Error(tokens.length === 1 && tokens[0]!.includes("-")
      ? `a way joins at least two points; ${JSON.stringify(tokens[0])} is one name, so put spaces around -`
      : "a way joins at least two points");
  }
  return hops;
};
