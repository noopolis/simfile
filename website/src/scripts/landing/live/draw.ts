// Draws one moment of the live world on a 2D canvas, top down: x to the right, z down.
import type { Geometry, Pose } from './geometry';
import { poseAt, type Frame } from './world';

export type Selection = { kind: 'walker' | 'body'; id: string } | undefined;

const css = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

export interface View {
  scale: number;
  ox: number;
  oz: number;
}

export const fitView = (geometry: Geometry, width: number, height: number): View => {
  const { minX, maxX, minZ, maxZ } = geometry.bounds;
  const pad = 22;
  const scale = Math.min((width - pad * 2) / (maxX - minX), (height - pad * 2) / (maxZ - minZ));
  return { scale, ox: (width - (maxX - minX) * scale) / 2 - minX * scale, oz: (height - (maxZ - minZ) * scale) / 2 - minZ * scale };
};

export const toScreen = (view: View, p: Pose | [number, number]): [number, number] =>
  p.length === 4 ? [view.ox + p[0] * view.scale, view.oz + p[2] * view.scale] : [view.ox + p[0] * view.scale, view.oz + p[1] * view.scale];

export interface Placed {
  walkers: Record<string, [number, number]>;
  bodies: Record<string, { at: [number, number]; heading: number }>;
}

/** Screen positions of every walker and body at fraction `f` of the frame's tick. */
export const place = (view: View, frame: Frame, f: number): Placed => {
  const bodies: Placed['bodies'] = {};
  for (const [id, body] of Object.entries(frame.bodies)) {
    const pose = poseAt(body, f);
    bodies[id] = { at: toScreen(view, pose), heading: pose[3] };
  }
  const walkers: Placed['walkers'] = {};
  for (const [id, walker] of Object.entries(frame.walkers)) {
    if (walker.state !== 'riding') walkers[id] = toScreen(view, poseAt(walker, f));
  }
  return { walkers, bodies };
};

export const drawWorld = (ctx: CanvasRenderingContext2D, geometry: Geometry, view: View, frame: Frame, placed: Placed, selection: Selection): void => {
  const ink = css('--ink'), sub = css('--sub'), faint = css('--faint'), line2 = css('--line-2'), sig = css('--sig'), sigHi = css('--sig-hi');
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Walkable streets as dark bands with a faint kerb, then the tram track bed and its rail.
  for (const [stroke, w, extra] of [[line2, 3, 1.5], ['#050608', 3, 0]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(2.5, w * view.scale) + extra;
    ctx.beginPath();
    for (const [a, b] of geometry.links) {
      ctx.moveTo(...toScreen(view, geometry.nodes[a]!));
      ctx.lineTo(...toScreen(view, geometry.nodes[b]!));
    }
    ctx.stroke();
  }
  for (const [stroke, w] of [['#08090b', 2.6], [sig, 0.18]] as const) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1, w * view.scale);
    for (const line of geometry.lines) for (const stop of line.stops) {
      ctx.beginPath();
      stop.path.forEach((p, i) => (i ? ctx.lineTo : ctx.moveTo).apply(ctx, toScreen(view, p)));
      ctx.stroke();
    }
  }

  ctx.font = `500 9.5px ${css('--mono')}`;
  ctx.textBaseline = 'middle';
  // Stops: a tick on the rail and the stop id.
  ctx.fillStyle = faint;
  for (const line of geometry.lines) for (const stop of line.stops) {
    const [x, y] = toScreen(view, stop.path[0]!);
    ctx.fillRect(x - 1, y - 5, 2, 10);
  }
  // Places: labels above the street on the north side, below it on the south side.
  const midY = toScreen(view, [0, (geometry.bounds.minZ + geometry.bounds.maxZ) / 2])[1];
  for (const placeInfo of Object.values(geometry.places)) {
    if (!placeInfo.at) continue;
    const [x, y] = toScreen(view, placeInfo.at);
    if (placeInfo.square) {
      ctx.fillStyle = css('--panel-2');
      ctx.beginPath();
      ctx.arc(x, y, 7 * view.scale, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = sub;
    ctx.textAlign = 'center';
    ctx.fillText(placeInfo.label.toUpperCase(), x, y + (placeInfo.square ? 0 : y > midY ? 14 : -14));
  }

  // Bodies: a rounded box along its heading, with the rider count.
  for (const [id, { at, heading }] of Object.entries(placed.bodies)) {
    const size = geometry.bodies[id]?.size ?? [4, 2, 2];
    const len = size[0] * view.scale, wid = Math.max(6, size[2] * view.scale * 1.6);
    ctx.save();
    ctx.translate(at[0], at[1]);
    ctx.rotate(heading);
    ctx.fillStyle = selection?.kind === 'body' && selection.id === id ? sigHi : sig;
    ctx.beginPath();
    ctx.roundRect(-len / 2, -wid / 2, len, wid, 3);
    ctx.fill();
    ctx.restore();
    const riders = frame.bodies[id]?.passengers.length ?? 0;
    if (riders) {
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      ctx.fillText(String(riders), at[0], at[1] - wid / 2 - 8);
    }
  }

  // Walkers: ink dots while moving, hollow while waiting, dim at a place.
  for (const [id, [x, y]] of Object.entries(placed.walkers)) {
    const walker = frame.walkers[id]!;
    const selected = selection?.kind === 'walker' && selection.id === id;
    ctx.beginPath();
    ctx.arc(x, y, selected ? 4.5 : 3.5, 0, Math.PI * 2);
    if (walker.state === 'waiting') {
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.5;
      ctx.stroke();
    } else {
      ctx.fillStyle = walker.state === 'home' ? sub : ink;
      ctx.fill();
    }
    if (selected) {
      ctx.strokeStyle = sigHi;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(x, y, 9, 0, Math.PI * 2);
      ctx.stroke();
    }
    if (selected || walker.state !== 'home') {
      ctx.fillStyle = selected ? sigHi : sub;
      ctx.textAlign = 'left';
      ctx.fillText(id, x + 7, y - 7);
    }
  }
};

/** The walker or body under a screen point, if any. */
export const hitTest = (placed: Placed, x: number, y: number): Selection => {
  let best: Selection, bestD = 14;
  for (const [id, [wx, wy]] of Object.entries(placed.walkers)) {
    const d = Math.hypot(wx - x, wy - y);
    if (d < bestD) [best, bestD] = [{ kind: 'walker', id }, d];
  }
  if (best) return best;
  for (const [id, { at }] of Object.entries(placed.bodies)) {
    if (Math.hypot(at[0] - x, at[1] - y) < 26) return { kind: 'body', id };
  }
  return undefined;
};
