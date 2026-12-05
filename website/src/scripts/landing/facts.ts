// Facts for the landing cards, computed when the site builds by running the
// tram-street example through the real engine. Nothing here is typed by hand:
// change the Simfile and the cards change with it.
import type { RuntimeTraceEvent } from 'simfile/browser';
import { describeEvent, type Names } from './live/causes.ts';

export type CreateWorld = typeof import('simfile/browser').createBrowserWorld;

export interface SeedRun {
  seed: string;
  /** Tick at which the `market-fills` rule fired, if it did. */
  fillsAt?: number;
  /** Non-clock events per tick, for the tiny activity strip. */
  perTick: number[];
  events: number;
}

export interface ChainStep {
  kind: string;
  tick?: number;
  text: string;
}

export interface LandingFacts {
  ticks: number;
  runs: [SeedRun, SeedRun, SeedRun];
  chain: ChainStep[];
  probe: { id: string; expect: number; matched: number; tick?: number };
  boardings: number;
  walkers: number;
}

const TICKS = 80;
const RULE = 'market-fills';

const tickOf = (event: RuntimeTraceEvent): number | undefined => {
  const p = event.payload as { tick?: number } | null;
  return typeof p?.tick === 'number' ? p.tick : undefined;
};

/** The example's text: the Simfile and the files it references, keyed as it writes them. */
export interface ExampleSource {
  source: string;
  files: Record<string, string>;
}

const runSeed = (create: CreateWorld, { source, files }: ExampleSource, seed: string) => {
  const world = create(source, { runId: 'landing', ticks: TICKS, seed, files });
  const events: RuntimeTraceEvent[] = [];
  const perTick: number[] = [];
  let tick = 0;
  while (!world.done) {
    const step = world.step();
    events.push(...step.events);
    perTick[tick] = step.events.filter((e) => e.kind !== 'clock.sync').length;
    tick += 1;
  }
  events.push(...world.finish());
  return { events, perTick, seed: world.seed };
};

/** Runs the example with its own seed twice and with other seeds until one fills the market at another tick. */
export const landingFacts = (create: CreateWorld, source: ExampleSource, names: Names): LandingFacts => {
  const first = runSeed(create, source, 'tram-street-1');
  const again = runSeed(create, source, 'tram-street-1');
  const fills = (run: { events: RuntimeTraceEvent[] }) => {
    const fired = run.events.find((e) => e.kind === 'rule.fired' && e.actor === RULE);
    return fired ? tickOf(fired) ?? undefined : undefined;
  };
  let other = runSeed(create, source, 'harbour-2');
  for (const seed of ['harbour-3', 'north-7', 'canal-11', 'mill-5']) {
    if (fills(other) !== fills(first)) break;
    other = runSeed(create, source, seed);
  }
  const asRun = (run: ReturnType<typeof runSeed>): SeedRun => ({
    events: run.events.filter((e) => e.kind !== 'clock.sync').length,
    fillsAt: fills(run),
    perTick: run.perTick,
    seed: run.seed,
  });

  const byId = new Map(first.events.map((e) => [e.event_id ?? '', e]));
  const left = first.events.find((e) => e.kind === 'presence.left' && e.cause_event_ids?.some((id) => byId.get(id)?.actor === RULE));
  const chain: ChainStep[] = [];
  for (let current = left; current && chain.length < 4; current = byId.get(current.cause_event_ids?.[0] ?? '')) {
    chain.push({ kind: current.kind, text: describeEvent(current, names), ...(tickOf(current) !== undefined ? { tick: tickOf(current)! } : {}) });
  }

  const matched = first.events.filter((e) => e.kind === 'rule.fired' && e.actor === RULE).length;
  return {
    boardings: first.events.filter((e) => e.kind === 'service.boarded').length,
    chain,
    probe: { expect: 1, id: RULE, matched, ...(fills(first) !== undefined ? { tick: fills(first)! } : {}) },
    runs: [asRun(first), asRun(again), asRun(other)],
    ticks: TICKS,
    walkers: new Set(first.events.filter((e) => e.kind === 'presence.arrived').map((e) => e.actor)).size,
  };
};
