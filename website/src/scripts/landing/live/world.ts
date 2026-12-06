// One live session over the real engine, stepped on demand. Stepped ticks are
// kept as frames in a ring buffer of the latest `maxFrames`, so the scrubber can
// go back over the retained window without re-running anything and memory stays
// bounded however long the session runs; going forward past the last frame steps
// the engine. Events leave `byId` with their frame, so a cause that fell out of
// the window reads as not in the record.
import type { BrowserWorldSession, RuntimeTraceEvent, RuntimeVariableSample, TransitSample } from 'simfile/browser';
import type { Geometry, Pose } from './geometry';

export type WalkerState = 'home' | 'walking' | 'waiting' | 'riding';

export interface Motion {
  from: Pose;
  to: Pose;
  trail?: Pose[];
  times?: number[];
}

export interface WalkerFrame extends Motion {
  state: WalkerState;
  place?: string;
  body?: string;
  stop?: string;
  crowded?: boolean;
}

export interface BodyFrame extends Motion {
  stop?: string;
  nextStop?: string;
  passengers: string[];
}

export interface Frame {
  sample: RuntimeVariableSample;
  events: RuntimeTraceEvent[];
  walkers: Record<string, WalkerFrame>;
  bodies: Record<string, BodyFrame>;
}

type CreateWorld = (source: string, options: { runId: string; ticks: number; seed?: string; files?: Record<string, string> }) => BrowserWorldSession;

const payloadPose = (event: RuntimeTraceEvent | undefined, key: string): Pose[] | Pose | undefined =>
  event && event.payload && typeof event.payload === 'object' && !Array.isArray(event.payload)
    ? (event.payload as Record<string, Pose[] | Pose | undefined>)[key]
    : undefined;

/** Frames kept by default: far more than the landing's 32 ticks, so only a long session drops any. */
export const defaultMaxFrames = 512;

export class LiveWorld {
  /** The retained window of frames; `frames[0]` is tick `first`. */
  readonly frames: Frame[] = [];
  /** The tick of `frames[0]`: above 0 once earlier ticks have been dropped. */
  first = 0;
  readonly byId = new Map<string, RuntimeTraceEvent>();
  private session!: BrowserWorldSession;
  private lastWalker: Record<string, Pose> = {};
  private lastBody: Record<string, Pose> = {};

  private readonly create: CreateWorld;
  private readonly source: string;
  private readonly geometry: Geometry;
  readonly ticks: number;
  private readonly files: Record<string, string>;
  private readonly maxFrames: number;

  constructor(create: CreateWorld, source: string, geometry: Geometry, ticks: number, files: Record<string, string> = {}, maxFrames = defaultMaxFrames) {
    this.create = create;
    this.source = source;
    this.geometry = geometry;
    this.ticks = ticks;
    this.files = files;
    this.maxFrames = maxFrames;
    this.reset();
  }

  get seed(): string {
    return this.session.seed;
  }

  reset(seed?: string): void {
    this.session = this.create(this.source, { runId: 'live', ticks: this.ticks, seed, files: this.files });
    this.frames.length = 0;
    this.first = 0;
    this.byId.clear();
    this.lastWalker = { ...this.geometry.starts };
    this.lastBody = {};
  }

  /** One past the latest stepped tick. */
  get stepped(): number {
    return this.first + this.frames.length;
  }

  /** True when earlier ticks fell out of the retained window. */
  get dropped(): boolean {
    return this.first > 0;
  }

  /** The retained frame of `tick`, if it is still in the window and has run. */
  frameAt(tick: number): Frame | undefined {
    return this.frames[tick - this.first];
  }

  /** Steps the engine until `tick` has a frame; a tick before the window gets the window's first frame. */
  frame(tick: number): Frame {
    while (this.stepped <= tick && !this.session.done) {
      this.frames.push(this.toFrame());
      this.evict();
    }
    return this.frames[Math.max(0, Math.min(tick - this.first, this.frames.length - 1))]!;
  }

  private evict(): void {
    while (this.frames.length > this.maxFrames) {
      const gone = this.frames.shift()!;
      this.first += 1;
      for (const event of gone.events) if (event.event_id) this.byId.delete(event.event_id);
    }
  }

  private toFrame(): Frame {
    const { sample, events } = this.session.step();
    for (const event of events) if (event.event_id) this.byId.set(event.event_id, event);
    const bodies: Record<string, BodyFrame> = {};
    for (const body of sample.bodies ?? []) {
      const from = this.lastBody[body.id] ?? body.at;
      bodies[body.id] = {
        from, to: body.at, trail: body.trail as Pose[] | undefined,
        stop: body.stop, nextStop: body.nextStop, passengers: body.passengers ?? [],
      };
      this.lastBody[body.id] = body.at;
    }
    const where = new Map<string, string>();
    for (const [place, agents] of Object.entries(sample.occupancy)) for (const agent of agents) where.set(agent, place);
    const walkers: Record<string, WalkerFrame> = {};
    for (const agent of this.geometry.agents) {
      const from = this.lastWalker[agent] ?? [0, 0, 0, 0];
      const transit = sample.transit.find((t: TransitSample) => t.agent === agent);
      const arrived = events.find((e) => e.kind === 'presence.arrived' && e.actor === agent && payloadPose(e, 'at'));
      let walker: WalkerFrame;
      if (transit?.stage === 'riding' && transit.body && bodies[transit.body]) {
        const body = bodies[transit.body];
        walker = { from: body.from, to: body.to, trail: body.trail, state: 'riding', body: transit.body };
      } else if (transit?.at) {
        walker = {
          from, to: transit.at as Pose, trail: transit.trail as Pose[] | undefined, times: transit.trailTimes,
          state: transit.stage === 'waiting' ? 'waiting' : 'walking', stop: transit.board,
          crowded: transit.navigation === 'crowded',
        };
      } else if (arrived) {
        walker = {
          from, to: payloadPose(arrived, 'at') as Pose, trail: payloadPose(arrived, 'trail') as Pose[] | undefined,
          times: (arrived.payload as { trailTimes?: number[] }).trailTimes, state: 'home', place: where.get(agent),
        };
      } else {
        walker = { from, to: from, state: transit ? 'walking' : 'home', place: where.get(agent) };
      }
      walkers[agent] = walker;
      this.lastWalker[agent] = walker.to;
    }
    return { sample, events, walkers, bodies };
  }
}

/** Where a motion is at fraction `f` of its tick, following its trail when it has one. */
export const poseAt = (motion: Motion, f: number): Pose => {
  const points = motion.trail && motion.trail.length > 1 ? motion.trail : [motion.from, motion.to];
  const times = motion.times && motion.times.length === points.length
    ? motion.times
    : points.map((_, i) => i / (points.length - 1));
  if (f <= times[0]!) return points[0]!;
  for (let i = 1; i < points.length; i++) {
    if (f <= times[i]!) {
      const span = times[i]! - times[i - 1]! || 1;
      const k = (f - times[i - 1]!) / span;
      const a = points[i - 1]!, b = points[i]!;
      return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k, b[3]];
    }
  }
  return points.at(-1)!;
};
