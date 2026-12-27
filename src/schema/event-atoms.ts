import { simfileEventKinds, type Simfile } from "./model.js";

export const admittedEventKinds = (simfile: Simfile): ReadonlySet<string> => {
  const kinds = new Set<string>(simfileEventKinds);
  for (const kind of simfile.dynamics?.event_kinds ?? []) {
    if (kinds.has(kind)) throw new Error(`duplicate or reserved dynamics event kind ${kind}`);
    kinds.add(kind);
  }
  return kinds;
};

/** One `event:` leaf of a `when:` tree: a kind and its optional filters. */
export interface EventAtom {
  event: string;
  actor?: string;
  target?: string;
  scope?: string;
}

/** The event kinds a crowd member's travel and goals can mint. */
export const MEMBER_EVENT_KINDS: ReadonlySet<string> = new Set([
  "presence.left", "presence.arrived", "presence.rerouted", "service.boarded", "service.alighted",
  "instrument.answered", "goal.met", "goal.late", "goal.missed", "group.split", "group.rejoined", "profile.switched"
]);

const collect = (node: unknown, into: EventAtom[]): void => {
  if (!node || typeof node !== "object") return;
  const value = node as Record<string, unknown>;
  if (typeof value.event === "string") into.push(value as unknown as EventAtom);
  for (const key of ["all", "any"] as const) if (Array.isArray(value[key])) for (const child of value[key] as unknown[]) collect(child, into);
  if (value.not !== undefined) collect(value.not, into);
};

/** Every `event:` atom anything in the world can react to: rules, generators and probes. */
export const reactiveEventAtoms = (simfile: Pick<Simfile, "rules" | "probes" | "generators">): EventAtom[] => {
  const atoms: EventAtom[] = [];
  for (const rule of Object.values(simfile.rules)) collect(rule.when, atoms);
  for (const generator of Object.values(simfile.generators)) collect(generator.when, atoms);
  for (const probe of Object.values(simfile.probes)) {
    collect(probe.when, atoms);
    collect(probe.after, atoms);
  }
  return atoms;
};
