import { gridStep, toScreen, type LightBounds, type LightCamera, type LightViewport } from "./lightCamera.js";
import { placeVisibleCrowd, visibleWorldBounds } from "./crowdPlacement.js";
import type { LightHit, LightHitTargets } from "./lightHitTest.js";
import type { LightDataPalette, LightTheme } from "./lightPalette.js";
import type { LightFrame, LightStaticScene } from "./lightScene.js";
import { drawPlanMoment } from "./planDraw.js";

export interface LightDrawInput {
  readonly agentScale: number;
  readonly camera: LightCamera;
  /** Device pixel ratio, so hairlines and cached layers stay crisp. */
  readonly dpr?: number;
  readonly frame: LightFrame;
  readonly hover?: LightHit;
  readonly palette: LightDataPalette;
  readonly scene: LightStaticScene;
  readonly selectedId: string;
  readonly showLabels: boolean;
  readonly theme: LightTheme;
  readonly viewport: LightViewport;
}

/** Above this many walkers, marks become plain dots drawn in two batched paths. */
export const chipActorLimit = 120;
/** Up to this many walkers, each chip also carries its name when labels are on. */
export const nameActorLimit = 24;
const tau = Math.PI * 2;

const drawBackdrop = (ctx: CanvasRenderingContext2D, input: LightDrawInput): void => {
  const { camera, theme, viewport } = input;
  ctx.fillStyle = theme.scene;
  ctx.fillRect(0, 0, viewport.width, viewport.height);
  const step = gridStep(camera.scale, 32);
  const [x0, y1] = [-camera.ox / camera.scale, camera.oy / camera.scale];
  const [x1, y0] = [(viewport.width - camera.ox) / camera.scale, (camera.oy - viewport.height) / camera.scale];
  const columns = Math.ceil((x1 - x0) / step) + 1;
  const rows = Math.ceil((y1 - y0) / step) + 1;
  if (columns * rows > 8000) return;
  ctx.fillStyle = "rgba(255, 255, 255, 0.055)";
  for (let gx = Math.floor(x0 / step) * step; gx <= x1; gx += step) {
    for (let gy = Math.floor(y0 / step) * step; gy <= y1; gy += step) {
      const [sx, sy] = toScreen(camera, gx, gy);
      ctx.fillRect(Math.round(sx), Math.round(sy), 1, 1);
    }
  }
};

const drawCorners = (ctx: CanvasRenderingContext2D, camera: LightCamera, bounds: LightBounds): void => {
  const [left, top] = toScreen(camera, bounds.minX, bounds.maxY);
  const [right, bottom] = toScreen(camera, bounds.maxX, bounds.minY);
  const arm = 14;
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const [x, y, dx, dy] of [[left, top, 1, 1], [right, top, -1, 1], [left, bottom, 1, -1], [right, bottom, -1, -1]] as const) {
    const px = Math.round(x) + 0.5;
    const py = Math.round(y) + 0.5;
    ctx.moveTo(px + dx * arm, py);
    ctx.lineTo(px, py);
    ctx.lineTo(px, py + dy * arm);
  }
  ctx.stroke();
};

const drawStreets = (ctx: CanvasRenderingContext2D, input: LightDrawInput): void => {
  const { camera, scene } = input;
  const trace = () => {
    ctx.beginPath();
    for (const street of scene.streets) {
      street.points.forEach(([x, y], index) => {
        const [sx, sy] = toScreen(camera, x, y);
        if (index === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
    }
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  trace();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.035)";
  ctx.lineWidth = 7;
  ctx.stroke();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();
};

const placeRect = (camera: LightCamera, place: LightStaticScene["places"][number]) => {
  const [cx, cy] = toScreen(camera, place.x, place.y);
  const hw = place.halfW * camera.scale;
  const hh = place.halfH * camera.scale;
  const angle = place.angle ?? 0;
  const ex = Math.abs(Math.cos(angle)) * hw + Math.abs(Math.sin(angle)) * hh;
  const ey = Math.abs(Math.sin(angle)) * hw + Math.abs(Math.cos(angle)) * hh;
  return { angle, cx, cy, hh, hw, x0: cx - ex, x1: cx + ex, y0: cy - ey, y1: cy + ey };
};

const drawPlaces = (ctx: CanvasRenderingContext2D, input: LightDrawInput): LightHitTargets["places"] => {
  const { camera, frame, scene, selectedId, showLabels, theme } = input;
  const rects: Array<LightHitTargets["places"][number]> = [];
  for (const place of scene.places) {
    const rect = placeRect(camera, place);
    rects.push({ id: place.id, x0: rect.x0, x1: rect.x1, y0: rect.y0, y1: rect.y1 });
    const selected = place.id === selectedId;
    const width = rect.hw * 2;
    const height = rect.hh * 2;
    const radius = place.square ? Math.min(width, height) / 2 : Math.min(8, width / 4, height / 4);
    ctx.save();
    ctx.translate(rect.cx, rect.cy);
    ctx.rotate(-rect.angle);
    ctx.beginPath();
    ctx.roundRect(-rect.hw + 0.5, -rect.hh + 0.5, width - 1, height - 1, radius);
    ctx.fillStyle = theme.scene;
    ctx.fill();
    ctx.fillStyle = selected ? "rgba(124, 92, 255, 0.22)" : "rgba(124, 92, 255, 0.055)";
    ctx.fill();
    ctx.strokeStyle = selected ? theme.accentHi : "rgba(168, 145, 255, 0.34)";
    ctx.lineWidth = selected ? 1.5 : 1;
    ctx.setLineDash(place.square && !selected ? [3, 3] : []);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
    if (!showLabels && !selected) continue;
    const label = place.label;
    ctx.textBaseline = "alphabetic";
    ctx.textAlign = "left";
    ctx.font = `500 12px ${theme.sans}`;
    ctx.fillStyle = selected ? theme.ink : theme.sub;
    ctx.fillText(label, rect.x0 + 1, rect.y0 - 6);
    const labelEnd = rect.x0 + 1 + ctx.measureText(label).width;
    const count = String(frame.occupancy.get(place.id) ?? 0);
    ctx.font = `500 11px ${theme.mono}`;
    const countX = Math.max(rect.x1 - 1 - ctx.measureText(count).width, labelEnd + 8);
    ctx.fillStyle = count !== "0" ? theme.accentHi : theme.faint;
    ctx.fillText(count, countX, rect.y0 - 6);
  }
  return rects;
};

/** Above this many bodies, each draws as one short stroke in a single batched path. */
export const batchedBodyLimit = 200;

const drawBodies = (ctx: CanvasRenderingContext2D, input: LightDrawInput): LightHitTargets["bodies"] => {
  const { agentScale, camera, frame, palette, selectedId, showLabels, theme } = input;
  const dense = frame.bodies.length > batchedBodyLimit;
  const targets: Array<LightHitTargets["bodies"][number]> = [];
  for (const body of frame.bodies) {
    const [x, y] = toScreen(camera, body.x, body.y);
    const halfLength = body.length !== undefined ? Math.max(6, body.length * camera.scale / 2) : (dense ? 4 : 10) * agentScale;
    const halfWidth = body.width !== undefined ? Math.max(2.5, body.width * camera.scale / 2) : (dense ? 1.4 : 3.5) * agentScale;
    targets.push({ halfLength, halfWidth, heading: body.heading, id: body.id, x, y, ...(body.nodeId ? { nodeId: body.nodeId } : {}) });
  }
  if (dense) {
    ctx.beginPath();
    for (const target of targets) {
      const dx = Math.cos(target.heading) * target.halfLength;
      const dy = -Math.sin(target.heading) * target.halfLength;
      ctx.moveTo(target.x - dx, target.y - dy);
      ctx.lineTo(target.x + dx, target.y + dy);
    }
    ctx.strokeStyle = palette.body;
    ctx.lineWidth = (targets[0]?.halfWidth ?? 1.4) * 2;
    ctx.lineCap = "round";
    ctx.globalAlpha = 0.85;
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  frame.bodies.forEach((body, index) => {
    const target = targets[index]!;
    const selected = body.nodeId !== undefined && body.nodeId === selectedId;
    if (dense && !selected) return;
    const { halfLength, halfWidth } = target;
    ctx.save();
    ctx.translate(target.x, target.y);
    ctx.rotate(-body.heading);
    ctx.beginPath();
    ctx.roundRect(-halfLength, -halfWidth, halfLength * 2, halfWidth * 2, halfWidth);
    ctx.fillStyle = palette.body;
    ctx.shadowColor = palette.body;
    ctx.shadowBlur = 10;
    ctx.fill();
    ctx.shadowBlur = 0;
    if (selected) {
      ctx.strokeStyle = theme.accentHi;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }
    ctx.restore();
    if (showLabels && frame.bodies.length <= 40) {
      ctx.font = `500 10px ${theme.mono}`;
      ctx.textAlign = "center";
      ctx.textBaseline = "alphabetic";
      ctx.fillStyle = theme.sub;
      const riders = body.riders ? ` · ${body.riders} aboard` : "";
      ctx.fillText(`${body.label}${riders}`, target.x, target.y - Math.max(halfWidth, halfLength * Math.abs(Math.sin(body.heading))) - 8);
    }
  });
  return targets;
};

const drawActors = (
  ctx: CanvasRenderingContext2D,
  input: LightDrawInput,
): Pick<LightHitTargets, "actorIds" | "actorRadius" | "actorXY"> => {
  const { agentScale, camera, frame, palette, selectedId, showLabels, theme } = input;
  const count = frame.actors.length;
  const chips = count <= chipActorLimit;
  const radius = chips
    ? Math.min(14, Math.max(5, camera.scale * 0.14)) * agentScale
    : Math.max(1.6, 2.6 * agentScale);
  const actorXY = new Float64Array(count * 2);
  const actorIds = frame.actors.map((actor) => actor.id);
  frame.actors.forEach((actor, index) => {
    const [x, y] = toScreen(camera, actor.x, actor.y);
    actorXY[index * 2] = x;
    actorXY[index * 2 + 1] = y;
  });
  if (!chips) {
    for (const moving of [false, true]) {
      ctx.beginPath();
      frame.actors.forEach((actor, index) => {
        if (actor.moving !== moving || actor.waiting) return;
        const x = actorXY[index * 2]!;
        const y = actorXY[index * 2 + 1]!;
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, tau);
      });
      ctx.fillStyle = moving ? palette.walker : palette.walkerRest;
      ctx.globalAlpha = moving ? 1 : 0.7;
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    ctx.beginPath();
    frame.actors.forEach((actor, index) => {
      if (!actor.waiting) return;
      ctx.moveTo(actorXY[index * 2]! + radius + 0.5, actorXY[index * 2 + 1]!);
      ctx.arc(actorXY[index * 2]!, actorXY[index * 2 + 1]!, radius + 0.5, 0, tau);
    });
    ctx.strokeStyle = palette.walker;
    ctx.lineWidth = 1.4;
    ctx.stroke();
  } else {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const initialsFont = `600 ${Math.max(8, radius * 0.82).toFixed(1)}px ${theme.mono}`;
    ctx.font = initialsFont;
    frame.actors.forEach((actor, index) => {
      const x = actorXY[index * 2]!;
      const y = actorXY[index * 2 + 1]!;
      ctx.beginPath();
      ctx.arc(x, y, radius, 0, tau);
      if (actor.moving) {
        ctx.fillStyle = palette.walker;
        ctx.fill();
        ctx.fillStyle = palette.walkerText;
      } else {
        ctx.fillStyle = theme.scene;
        ctx.fill();
        ctx.strokeStyle = palette.walkerRest;
        ctx.lineWidth = 1.25;
        ctx.stroke();
        ctx.fillStyle = theme.ink;
      }
      if (radius >= 7) ctx.fillText(actor.initials, x, y + 0.5);
    });
    if (showLabels && count <= nameActorLimit && radius >= 9) {
      ctx.font = `500 11px ${theme.sans}`;
      ctx.fillStyle = theme.sub;
      ctx.textBaseline = "top";
      frame.actors.forEach((actor, index) => {
        if (actor.id === selectedId || actor.id === input.hover?.id) return;
        ctx.fillText(actor.label, actorXY[index * 2]!, actorXY[index * 2 + 1]! + radius + 4);
      });
      ctx.textBaseline = "middle";
      ctx.font = initialsFont;
    }
  }
  const selectedIndex = actorIds.indexOf(selectedId);
  if (selectedIndex >= 0) {
    ctx.beginPath();
    ctx.arc(actorXY[selectedIndex * 2]!, actorXY[selectedIndex * 2 + 1]!, radius + 4, 0, tau);
    ctx.strokeStyle = theme.accentHi;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }
  return { actorIds, actorRadius: radius, actorXY };
};

const drawTag = (
  ctx: CanvasRenderingContext2D,
  theme: LightTheme,
  text: string,
  x: number,
  y: number,
  accent: boolean,
): void => {
  ctx.font = `500 12px ${theme.sans}`;
  const width = ctx.measureText(text).width + 14;
  const left = Math.min(Math.max(4, x), Math.max(4, ctx.canvas.clientWidth - width - 4));
  ctx.beginPath();
  ctx.roundRect(left, y - 11, width, 22, 11);
  ctx.fillStyle = "rgba(11, 15, 22, 0.88)";
  ctx.fill();
  ctx.strokeStyle = accent ? theme.accent : "rgba(255, 255, 255, 0.12)";
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = theme.ink;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(text, left + 7, y + 0.5);
};

const describeHit = (input: LightDrawInput, hit: LightHit): string | undefined => {
  const { frame, scene } = input;
  if (hit.kind === "actor") {
    const actor = frame.actors.find((candidate) => candidate.id === hit.id);
    if (!actor) return undefined;
    const place = scene.places.find((candidate) => candidate.id === actor.placeId);
    return place ? `${actor.label} · at ${place.label}` : `${actor.label}${actor.moving ? " · moving" : ""}`;
  }
  if (hit.kind === "body") return frame.bodies.find((body) => body.id === hit.id)?.label;
  const place = scene.places.find((candidate) => candidate.id === hit.id);
  return place ? `${place.label} · ${frame.occupancy.get(place.id) ?? 0} here` : undefined;
};

/** Draws one moment of the world and returns where every mark landed, for hit testing. */
export const drawLightMap = (ctx: CanvasRenderingContext2D, input: LightDrawInput): LightHitTargets => {
  let places: LightHitTargets["places"];
  let bodies: LightHitTargets["bodies"];
  let actors: Pick<LightHitTargets, "actorIds" | "actorRadius" | "actorXY">;
  if (input.scene.plan) {
    ({ places, bodies, ...actors } = drawPlanMoment(ctx, input, input.scene.plan));
  } else {
    drawBackdrop(ctx, input);
    drawCorners(ctx, input.camera, input.scene.bounds);
    drawStreets(ctx, input);
    places = drawPlaces(ctx, input);
    if (input.frame.crowd) {
      const visible = placeVisibleCrowd({
        bounds: visibleWorldBounds(input.camera, input.viewport),
        crowd: input.frame.crowd,
        places: input.scene.places,
        recordedMoving: input.frame.actors.filter((actor) => actor.moving).length,
        seed: input.frame.crowdSeed ?? "",
        tick: input.frame.crowdTick ?? 0,
      });
      if (visible.count > 0) {
        const dotR = Math.max(1.6, 2.2 * input.agentScale);
        ctx.beginPath();
        for (let i = 0; i < visible.count; i += 1) {
          const [sx, sy] = toScreen(input.camera, visible.xy[i * 2]!, visible.xy[i * 2 + 1]!);
          ctx.moveTo(sx + dotR, sy);
          ctx.arc(sx, sy, dotR, 0, tau);
        }
        ctx.fillStyle = input.palette.walkerRest;
        ctx.globalAlpha = 0.55;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
    bodies = drawBodies(ctx, input);
    actors = drawActors(ctx, input);
  }
  const tagFor = (hit: LightHit, accent: boolean) => {
    const text = describeHit(input, hit);
    if (text === undefined) return;
    let x = 0;
    let y = 0;
    if (hit.kind === "actor") {
      const index = actors.actorIds.indexOf(hit.id);
      x = actors.actorXY[index * 2]! + actors.actorRadius + 6;
      y = actors.actorXY[index * 2 + 1]!;
    } else if (hit.kind === "body") {
      const body = bodies.find((candidate) => candidate.id === hit.id)!;
      x = body.x + body.halfLength + 6;
      y = body.y;
    } else {
      const rect = places.find((candidate) => candidate.id === hit.id)!;
      x = rect.x0;
      y = rect.y1 + 16;
    }
    drawTag(ctx, input.theme, text, x, y, accent);
  };
  if (actors.actorIds.includes(input.selectedId) && input.hover?.id !== input.selectedId) {
    tagFor({ id: input.selectedId, kind: "actor" }, true);
  }
  if (input.hover) tagFor(input.hover, input.hover.id === input.selectedId);
  return { ...actors, bodies, places };
};
