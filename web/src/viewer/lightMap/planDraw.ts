import {
  aroundMark, boxCorners, drawArticulated, drawLabelPass, drawNorthArrow, drawRing, drawScaleBar, drawVehicle, drawWalkers, labelPriority,
  measureLabel, planMapStyle, scaleBarFor,
  type LabelInk, type LabelRequest, type Point, type WalkerState,
} from "../../../../src/plan-map/index.js";
import { toScreen } from "./lightCamera.js";
import { placeVisibleCrowd, visibleWorldBounds } from "./crowdPlacement.js";
import type { LightDrawInput } from "./lightDraw.js";
import type { LightHitTargets } from "./lightHitTest.js";
import type { PlanLayer } from "./planScene.js";

/** Above this many bodies, each draws as one short stroke in a single batched path. */
export const batchedPlanBodyLimit = 200;
/** Up to this many walkers carry their names when labels are on. */
export const planNameLimit = 24;
const countRoom = 22;

/** Screen corners of a scene footprint (world y up). */
const placeCorners = (input: LightDrawInput, place: LightDrawInput["scene"]["places"][number]): Point[] =>
  boxCorners({ angle: -(place.angle ?? 0), cx: place.x, cy: -place.y, halfH: place.halfH, halfW: place.halfW })
    .map(([x, y]) => toScreen(input.camera, x, -y));

const outline = (ctx: CanvasRenderingContext2D, corners: readonly Point[]): void => {
  ctx.beginPath();
  corners.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
  ctx.closePath();
};

const haloText = (ctx: CanvasRenderingContext2D, text: string, x: number, y: number, color: string): void => {
  ctx.lineJoin = "round";
  ctx.lineWidth = 3;
  ctx.strokeStyle = planMapStyle.halo;
  ctx.strokeText(text, x, y);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y);
};

/**
 * One moment of a world with a street plan: the cached city plan (shared
 * with simfile.org), then live occupancy counts beside place names, the
 * selected place, service vehicles at their true size, walkers as haloed
 * dots by state, and a scale bar with a north arrow.
 */
export const drawPlanMoment = (ctx: CanvasRenderingContext2D, input: LightDrawInput, plan: PlanLayer): LightHitTargets => {
  const { agentScale, camera, frame, palette, scene, selectedId, showLabels, theme, viewport } = input;
  const dpr = input.dpr ?? 1;
  const bar = scaleBarFor(camera, 110);
  const barRight = viewport.width - 22;
  const barBase = viewport.height - 78;
  const obstacles: Point[][] = [
    [[barRight - bar.px - 4, barBase - 22], [barRight + 4, barBase - 22], [barRight + 4, barBase + 4], [barRight - bar.px - 4, barBase + 4]],
    [[barRight - 16, barBase - 62], [barRight + 4, barBase - 62], [barRight + 4, barBase - 30], [barRight - 16, barBase - 30]],
  ];
  const still = plan.base.draw(ctx, plan.layout, {
    dpr,
    fonts: { mono: theme.mono, sans: theme.sans },
    height: viewport.height,
    labels: showLabels,
    placeSuffix: countRoom,
    view: camera,
    width: viewport.width,
  });
  // Names of moving marks join the still names in one collision pass at the end.
  const moving: LabelRequest[] = [];
  const inks = new Map<string, LabelInk>();
  const markFont = `500 10px ${theme.mono}`;
  const nameMark = (id: string, text: string, priority: number, color: string, candidates: (w: number, h: number) => LabelRequest["candidates"]) => {
    const size = measureLabel(ctx, text, markFont);
    moving.push({ candidates: candidates(size.width, size.height), height: size.height, id, priority, width: size.width });
    inks.set(id, { color, font: markFont, spacing: "0px", text });
  };

  const places: Array<LightHitTargets["places"][number]> = scene.places.map((place) => {
    const corners = placeCorners(input, place);
    const xs = corners.map((c) => c[0]);
    const ys = corners.map((c) => c[1]);
    if (place.id === selectedId || input.hover?.id === place.id) {
      outline(ctx, corners);
      ctx.strokeStyle = place.id === selectedId ? theme.accentHi : "rgba(255, 255, 255, 0.45)";
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    return { id: place.id, x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  });

  const dense = frame.bodies.length > batchedPlanBodyLimit;
  const bodies: Array<LightHitTargets["bodies"][number]> = frame.bodies.map((body) => {
    const [x, y] = toScreen(camera, body.x, body.y);
    const halfLength = body.length !== undefined ? Math.max(5, body.length * camera.scale / 2) : (dense ? 4 : 8) * agentScale;
    const halfWidth = body.width !== undefined ? Math.max(2, body.width * camera.scale / 2) : (dense ? 1.4 : 3) * agentScale;
    return { halfLength, halfWidth, heading: body.heading, id: body.id, x, y, ...(body.nodeId ? { nodeId: body.nodeId } : {}) };
  });
  if (dense) {
    ctx.beginPath();
    for (const target of bodies) {
      const dx = Math.cos(target.heading) * target.halfLength;
      const dy = -Math.sin(target.heading) * target.halfLength;
      ctx.moveTo(target.x - dx, target.y - dy);
      ctx.lineTo(target.x + dx, target.y + dy);
    }
    ctx.strokeStyle = palette.body;
    ctx.lineWidth = (bodies[0]?.halfWidth ?? 1.4) * 2;
    ctx.lineCap = "round";
    ctx.stroke();
  }
  frame.bodies.forEach((body, index) => {
    const target = bodies[index]!;
    const selected = body.nodeId !== undefined && body.nodeId === selectedId;
    if (dense && !selected) return;
    const colors = { body: palette.body, ...(selected ? { selected: theme.accentHi } : {}) };
    if (body.sections && !dense) {
      const onScreen = (p: readonly [number, number]) => toScreen(camera, p[0], p[1]);
      drawArticulated(ctx, body.sections.map((s) => ({ front: onScreen(s.front), rear: onScreen(s.rear) })), target.halfWidth * 2, colors);
    } else {
      drawVehicle(ctx, target.x, target.y, -body.heading, target.halfLength * 2, target.halfWidth * 2, colors);
    }
    if (showLabels && frame.bodies.length <= 40) {
      const riders = body.riders ? ` · ${body.riders} aboard` : "";
      const reachY = Math.max(target.halfWidth, target.halfLength * Math.abs(Math.sin(body.heading))) + 3;
      const reachX = Math.max(target.halfWidth, target.halfLength * Math.abs(Math.cos(body.heading))) + 4;
      nameMark(`vehicle:${body.nodeId ?? body.id}`, `${body.label}${riders}`, labelPriority.vehicle, theme.sub, (w, h) => [
        { angle: 0, x: target.x, y: target.y - reachY - h / 2 },
        { angle: 0, x: target.x, y: target.y + reachY + h / 2 },
        { angle: 0, x: target.x + reachX + w / 2, y: target.y },
        { angle: 0, x: target.x - reachX - w / 2, y: target.y },
      ]);
    }
  });

  const count = frame.actors.length;
  const radius = Math.max(2.2, Math.min(4.5, camera.scale * 0.5)) * agentScale;
  // Viewer-only on-demand placement for crowd counts currently inside the camera bounds.
  if (frame.crowd) {
    const visible = placeVisibleCrowd({
      bounds: visibleWorldBounds(camera, viewport),
      crowd: frame.crowd,
      links: plan.streetSegments,
      places: scene.places,
      planPlaces: plan.planPlaces,
      recordedMoving: frame.actors.filter((actor) => actor.moving || actor.waiting).length,
      seed: frame.crowdSeed ?? "",
      tick: frame.crowdTick ?? 0,
    });
    if (visible.count > 0) {
      const crowdXY = new Float64Array(visible.count * 2);
      for (let i = 0; i < visible.count; i += 1) {
        const [sx, sy] = toScreen(camera, visible.xy[i * 2]!, visible.xy[i * 2 + 1]!);
        crowdXY[i * 2] = sx;
        crowdXY[i * 2 + 1] = sy;
      }
      drawWalkers(ctx, crowdXY, visible.states, Math.max(1.8, radius * 0.8));
    }
  }
  const actorXY = new Float64Array(count * 2);
  const states: WalkerState[] = [];
  frame.actors.forEach((actor, index) => {
    const [x, y] = toScreen(camera, actor.x, actor.y);
    actorXY[index * 2] = x;
    actorXY[index * 2 + 1] = y;
    states.push(actor.waiting ? "waiting" : actor.moving && actor.placeId === undefined ? "moving" : "home");
  });
  drawWalkers(ctx, actorXY, states, radius);
  if (showLabels && count <= planNameLimit) {
    frame.actors.forEach((actor, index) => {
      // The selected or hovered walker carries the console's tag instead of a plain name.
      if (actor.placeId !== undefined || actor.id === selectedId || actor.id === input.hover?.id) return;
      nameMark(`walker:${actor.id}`, actor.label, labelPriority.walker, theme.sub,
        (w, h) => aroundMark(actorXY[index * 2]!, actorXY[index * 2 + 1]!, radius, w, h));
    });
  }
  const actorIds = frame.actors.map((actor) => actor.id);
  const selectedIndex = actorIds.indexOf(selectedId);
  if (selectedIndex >= 0) drawRing(ctx, actorXY[selectedIndex * 2]!, actorXY[selectedIndex * 2 + 1]!, radius + 4, theme.accentHi);

  const placed = drawLabelPass(ctx, [still, { inks, requests: moving }], {
    height: viewport.height,
    obstacles,
    selected: scene.places.some((place) => place.id === selectedId) ? `place:${selectedId}` : `vehicle:${selectedId}`,
    width: viewport.width,
  });
  ctx.font = markFont;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  for (const label of placed) {
    if (!label.id.startsWith("place:")) continue;
    const occupants = frame.occupancy.get(label.id.slice("place:".length)) ?? 0;
    haloText(ctx, String(occupants), label.x + label.width / 2 - countRoom + 6, label.y + 0.5, occupants > 0 ? theme.accentHi : theme.faint);
  }

  drawScaleBar(ctx, camera, barRight, barBase, dpr, `500 10px ${theme.mono}`);
  drawNorthArrow(ctx, barRight - 6, barBase - 42, `600 9px ${theme.sans}`);
  return { actorIds, actorRadius: radius, actorXY, bodies, places };
};
