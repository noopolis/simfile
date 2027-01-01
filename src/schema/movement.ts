import { z } from "zod";

import { simfileIdentifierSchema } from "./identifier.js";

const uniqueClasses = z.array(simfileIdentifierSchema).min(1).superRefine((values, context) => {
  if (new Set(values).size !== values.length) context.addIssue({ code: "custom", message: "classes must be unique" });
});

export const simfilePlaceSchema = z.object({
  label: z.string().min(1).optional(),
  kind: z.enum(["room", "square"]).default("room"),
  // The navigation node the place stands at (a point name before a map lowers). Walks to and
  // from it are derived from the network and a walking speed.
  at: z.number().int().nonnegative().optional(),
  // Optional area/place classes for movement profile rest_classes rules.
  classes: uniqueClasses.optional(),
  // Optional per-profile resting/parking capacity limits at this place.
  rest_capacity: z.record(simfileIdentifierSchema, z.number().int().positive()).optional(),
  // Street frontage. Windows are staff standing in a lit street window. A terrace
  // is outdoor seats filled from visitors by the clock and the weather.
  frontage: z.object({
    window: z.object({
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/u),
      from: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
      to: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
      slots: z.number().int().positive().max(12).default(4),
    }).strict().optional(),
    terrace: z.object({
      seats: z.number().int().positive().max(24),
      from: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
      to: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
    }).strict().optional(),
  }).strict().optional(),
}).strict();

const finite = z.number().finite();
export const bodyPoseSchema = z.tuple([finite, finite, finite, finite]);
const size = finite.positive();
export const simfileBodySchema = z.object({
  place: simfileIdentifierSchema.optional(),
  service: z.object({ line: z.string().min(1), start: z.string().min(1) }).strict().optional(),
  profile: simfileIdentifierSchema.optional(),
  at: bodyPoseSchema,
  // The body's own parking pose. A body parked there pulls into the start of a path before departing.
  stall: bodyPoseSchema.optional(),
  size: z.tuple([size, size, size])
}).strict().refine(body => !!body.service || !!body.place, { message: "a stationary body requires a place" });
const station = z.tuple([finite.min(0).max(1), finite, finite, finite, finite]);
const course = z.array(station).min(2).refine(points =>
  points[0]?.[0] === 0 && points.at(-1)?.[0] === 1 &&
  points.every((point, i) => !i || point[0] > points[i - 1]![0]),
{ message: "path progress must increase from zero to one" });
const node = z.number().int().nonnegative();
const key = z.string().min(1);
const gate = z.tuple([finite.min(0).max(1), node]);
const via = z.array(gate).min(2).refine(points => points.every((p, i) => !i || p[0] > points[i - 1][0]),
  { message: "navigation gate progress must increase" });
const linkOptions = z.object({
  lanes: z.number().int().min(1).optional(),
  width: size.optional(),
  classes: uniqueClasses.optional()
}).strict();
export type NavigationLinkOptions = z.infer<typeof linkOptions>;
const navigationLink = z.union([
  z.tuple([node, node]),
  z.tuple([node, node, key]),
  z.tuple([node, node, linkOptions]),
  z.tuple([node, node, key, linkOptions])
]);
export const navigationChangeSchema = z.object({ tick: node, section: key, closed: z.boolean() }).strict();
export const navigationOpeningSchema = z.object({
  section: key.optional(),
  node: node.optional(),
  cycle_ticks: z.number().int().min(2),
  open_ticks: z.number().int().min(1),
  offset_ticks: z.number().int().nonnegative().default(0),
  classes: uniqueClasses.optional()
}).strict().superRefine((opening, context) => {
  if ((opening.section === undefined) === (opening.node === undefined)) {
    context.addIssue({ code: "custom", message: "a timed opening names either section or node, not both" });
  }
  if (opening.open_ticks >= opening.cycle_ticks) {
    context.addIssue({ code: "custom", message: "open_ticks must be less than cycle_ticks", path: ["open_ticks"] });
  }
});
const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u);
// A share of each start-and-away pair of places that steps out for a while each day, as flow groups.
const outingSchema = z.object({
  id: key,
  share: z.number().positive().max(1),
  // Wall-clock time the outing's arrivals centre on, spread this many minutes either side.
  at: clockTime,
  spread_minutes: finite.nonnegative(),
  stay_minutes: finite.positive(),
  // Where the outing sets out from: the place members start the day at (default) or the one they go to.
  from: z.enum(["start", "away"]).optional()
}).strict();
export type NavigationOuting = z.infer<typeof outingSchema>;
const hourly = z.array(finite.nonnegative()).length(24);
const flowDemand = z.object({
  version: z.literal(1),
  walkers: hourly,
  // Optional return visits use real cohort anchors. Zones with no rate fill spare walking time.
  visits: z.array(z.object({
    cohorts: z.array(key).min(1), anchor: key, stay_minutes: size,
    approach_seconds: z.number().nonnegative().optional(), departures: hourly.optional(), edges: z.array(z.tuple([node, node])).optional(),
  }).strict()),
}).strict();
export const navigationSchema = z.object({
  nodes: z.array(bodyPoseSchema).min(2),
  links: z.array(navigationLink).min(1),
  foot_spacing: size.optional(),
  foot_starts: z.record(key, node).optional(),
  foot_places: z.record(key, z.record(key, node)).optional(),
  foot_clearance: z.record(z.string().regex(/^(0|[1-9][0-9]*)$/), size).optional(),
  single_file: z.array(key).optional(),
  // Interest management: "adaptive" (default) skips collision work for walkers nobody can reach
  // in the tick and keeps cohort members coarse outside observer zones; "full" always does full
  // spacing everywhere. foot_interest widens every interest region, and detail_radius sets the
  // radius in metres around in-world observers (default: 30 * foot_spacing).
  foot_detail: z.enum(["adaptive", "full"]).optional(),
  foot_interest: finite.nonnegative().optional(),
  detail_radius: finite.nonnegative().optional(),
  // Unsensed cohort members move as link counts. Spacing runs only near in-world observers.
  flow_groups: z.boolean().optional(),
  flow_demand: flowDemand.optional(),
  // The world's daily rhythm beyond each cohort's own goals: lunches, evenings out, night shifts.
  outings: z.array(outingSchema).optional(),
  // How much of the crowd's travel is persisted: "crowd" (default) withholds cohort streams,
  // "everyone" writes them. It never changes what happens in the run.
  trip_detail: z.enum(["crowd", "everyone"]).optional(),
  changes: z.array(navigationChangeSchema).optional(),
  openings: z.array(navigationOpeningSchema).optional(),
  // A disc every profile shares. Whoever is inside keeps going. Anyone else
  // inside `approach` metres waits until the disc is empty, then the higher
  // yield_priority enters. Used for crossings. Not a vehicle kind. With
  // `alternate`, the disc is a narrow passage instead: everyone going one way
  // passes while the other way waits, and after `alternate` ticks with someone
  // waiting the passage empties and turns to the other way.
  conflicts: z.array(z.object({
    node: node,
    radius: size,
    approach: size.optional(),
    alternate: z.number().int().positive().optional()
  }).strict()).optional()
}).strict().superRefine((navigation, context) => {
  navigation.conflicts?.forEach((conflict, index) => {
    if (conflict.node >= navigation.nodes.length) {
      context.addIssue({ code: "custom", message: "conflict node is outside the network", path: ["conflicts", index, "node"] });
    }
  });
  if (navigation.outings && navigation.flow_groups !== true) {
    context.addIssue({ code: "custom", message: "outings need flow_groups: true", path: ["outings"] });
  }
  const seen = new Set<string>();
  navigation.outings?.forEach((outing, index) => {
    if (seen.has(outing.id)) context.addIssue({ code: "custom", message: `outing ${outing.id} is named twice`, path: ["outings", index, "id"] });
    seen.add(outing.id);
  });
});
export type NavigationSpec = z.infer<typeof navigationSchema>;
export type NavigationChange = z.infer<typeof navigationChangeSchema>;
export type NavigationOpening = z.infer<typeof navigationOpeningSchema>;
export type NavigationGates = z.infer<typeof via>;
const footGates = z.object({ via, reverse_via: via.optional() }).strict();
const walkingCourse = footGates.extend({ by_agent: z.record(key, footGates).optional() }).strict();
const unavailable = z.object({ blocked: z.literal(true) }).strict();
export type WalkingCourse = z.infer<typeof walkingCourse>;
const ticks = z.number().int().positive();
const stopKey = z.string().min(1);
export const simfileServiceSchema = z.object({
  mode: z.string().trim().min(1),
  terminal: stopKey.optional(),
  // The service runs from `from` until `to` each day. Outside them, every body finishes
  // its way to the depot stop, sets down its riders, and parks in its stall.
  hours: z.object({ from: clockTime, to: clockTime, depot: stopKey }).strict().optional(),
  // How many riders one body carries; a rider finding it full waits for the next.
  capacity: z.number().int().positive().optional(),
  stops: z.array(z.object({ id: stopKey, dwell_ticks: ticks, travel_ticks: ticks, path: course, via: via.optional() }).strict()).min(2)
}).strict();
const ride = z.union([unavailable, z.object({
  access: walkingCourse.optional(), exit: walkingCourse.optional(),
  line: stopKey, board: stopKey, alight: stopKey,
  access_ticks: z.number().int().nonnegative(), exit_ticks: z.number().int().nonnegative()
}).strict()]);
export type ServiceSpec = z.infer<typeof simfileServiceSchema>;
export type RideBinding = z.infer<typeof ride>;
export type RideSpec = Exclude<RideBinding, { blocked: true }>;
const clearance = z.union([unavailable, z.object({
  access: walkingCourse.optional(), exit: walkingCourse.optional(),
  body: z.string().min(1), path: course, reverse_path: course.optional(), via: via.optional(), reverse_via: via.optional()
}).strict()]);
export type BodyPose = z.infer<typeof bodyPoseSchema>;
export type BodySpec = z.infer<typeof simfileBodySchema>;
export type ClearanceCourse = z.infer<typeof course>;
export type RouteClearance = z.infer<typeof clearance>;

export const simfileRouteSchema = z.object({
  from: simfileIdentifierSchema,
  to: simfileIdentifierSchema,
  mode: z.string().trim().min(1).optional(),
  ride: ride.optional(),
  walk: z.union([unavailable, walkingCourse]).optional(),
  clearance: z.record(z.string().min(1), clearance).optional(),
  travel_ticks: z.number().int().positive(),
  direction: z.enum(["bidirectional", "one_way"]).default("bidirectional")
}).strict();

export const simfileMoveSchema = z.object({
  action: z.literal("move"),
  route: simfileIdentifierSchema.optional(),
  agent: z.string().min(1),
  with: z.array(z.string().min(1)).min(1).optional(),
  to: simfileIdentifierSchema
}).strict().refine(move => {
  const riders = [move.agent, ...(move.with ?? [])];
  return new Set(riders).size === riders.length;
}, { path: ["with"], message: "each rider must appear once per move" });
