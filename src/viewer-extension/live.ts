import type { WorldMapRendererFrame } from "./index.js";

/**
 * A world act a renderer may submit to a live run: the generic `variable:set`
 * surface on a declared `fed_by` variable. The host stamps the tick it lands on.
 */
export interface ViewerLiveWorldAct {
  readonly act_id: string;
  readonly action: "variable:set";
  readonly variable: string;
  readonly value: number;
  readonly actor: string;
  readonly principal_id: string;
  readonly cause_event_ids?: readonly string[];
}

export interface ViewerLiveActResult {
  readonly accepted: boolean;
  readonly act_id: string;
  readonly event_id?: string;
  readonly apply_tick?: number;
  readonly code?: string;
}

/** A declared navigation section closed or reopened from the next tick on. */
export interface ViewerLiveNavigationChange {
  readonly section: string;
  readonly closed: boolean;
}

export type ViewerLiveState = "paused" | "playing" | "done";

/**
 * Present on a renderer frame only while the viewer drives a live browser
 * session. Recorded replays never carry it, so a renderer that finds no `live`
 * channel treats the run as read-only.
 */
export interface ViewerLiveSession {
  readonly runId: string;
  /** The tick the next step advances. */
  readonly tick: number;
  readonly ticks: number;
  readonly state: ViewerLiveState;
  play(): void;
  pause(): void;
  step(): void;
  /** Called with each new frame; returns the unsubscribe function. */
  subscribe(listener: (frame: WorldMapRendererFrame) => void): () => void;
  /** Queues acts for the next tick and resolves with their results once it is stepped. */
  submitActs(acts: readonly ViewerLiveWorldAct[]): Promise<readonly ViewerLiveActResult[]>;
  /** Present only when the session declares navigation; resolves with the sections closed next tick. */
  scheduleNavigation?(changes: readonly ViewerLiveNavigationChange[]): Promise<readonly string[]>;
}

/**
 * The stepping surface a live host adapts. `simfile/browser` sessions satisfy
 * it structurally; the viewer never imports a runtime to use it.
 */
export interface LiveSteppableSession<Step extends { readonly actResults: readonly ViewerLiveActResult[] }> {
  readonly runId: string;
  readonly tick: number;
  readonly ticks: number;
  readonly done: boolean;
  step(acts?: readonly (ViewerLiveWorldAct & { readonly at_tick: number })[]): Step;
  scheduleNavigation?(changes: readonly (ViewerLiveNavigationChange & { readonly tick: number })[]): string[];
}

export interface LiveSessionTimer {
  start(callback: () => void, intervalMs: number): unknown;
  stop(handle: unknown): void;
}

const defaultTimer: LiveSessionTimer = {
  start: (callback, intervalMs) => setInterval(callback, intervalMs),
  stop: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

/**
 * Adapts a steppable session into the renderer-facing channel. `toFrame`
 * turns each stepped tick into the frame the matched renderer receives.
 */
export function createViewerLiveSession<Step extends { readonly actResults: readonly ViewerLiveActResult[] }>(options: Readonly<{
  session: LiveSteppableSession<Step>;
  toFrame: (step: Step, live: ViewerLiveSession) => WorldMapRendererFrame;
  intervalMs: number;
  timer?: LiveSessionTimer;
}>): ViewerLiveSession {
  const { session, toFrame, intervalMs } = options;
  const timer = options.timer ?? defaultTimer;
  const listeners = new Set<(frame: WorldMapRendererFrame) => void>();
  let queued: { act: ViewerLiveWorldAct; resolve: (result: ViewerLiveActResult) => void }[] = [];
  let handle: unknown;
  let playing = false;

  const stop = (): void => {
    if (handle !== undefined) timer.stop(handle);
    handle = undefined;
    playing = false;
  };
  const advance = (): void => {
    if (session.done) return stop();
    const batch = queued;
    queued = [];
    const at = session.tick;
    const step = session.step(batch.map(({ act }) => ({ ...act, at_tick: at })));
    batch.forEach(({ act, resolve }, index) =>
      resolve(step.actResults[index] ?? { accepted: false, act_id: act.act_id, code: "not_applied" }));
    const frame = toFrame(step, live);
    for (const listener of listeners) listener(frame);
    if (session.done) stop();
  };

  const live: ViewerLiveSession = {
    get runId() { return session.runId; },
    get tick() { return session.tick; },
    get ticks() { return session.ticks; },
    get state(): ViewerLiveState { return session.done ? "done" : playing ? "playing" : "paused"; },
    play() {
      if (playing || session.done) return;
      playing = true;
      handle = timer.start(advance, intervalMs);
    },
    pause: stop,
    step() {
      if (!playing) advance();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    submitActs(acts) {
      return Promise.all(acts.map((act) => new Promise<ViewerLiveActResult>((resolve) => {
        if (session.done) resolve({ accepted: false, act_id: act.act_id, code: "run_closed" });
        else queued.push({ act, resolve });
      })));
    },
    ...(session.scheduleNavigation ? {
      scheduleNavigation(changes: readonly ViewerLiveNavigationChange[]) {
        const tick = session.tick;
        return Promise.resolve(session.scheduleNavigation!(changes.map((change) => ({ ...change, tick }))));
      },
    } : {}),
  };
  return live;
}
