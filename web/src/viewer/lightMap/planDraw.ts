import { toScreen } from "./lightCamera.js";
import type { LightDrawInput } from "./lightDraw.js";
import type { PlanLayer } from "./planScene.js";

/** Rail gauge drawn either side of a track centre line, in metres. */
const railOffset = 0.75;

/**
 * The city plan under everything else: ground, street bands with a faint
 * kerb line, tram rails and stop marks. Street widths are the recorded
 * link widths, so bands scale with the zoom like the footprints do.
 */
export const drawPlanGround = (ctx: CanvasRenderingContext2D, input: LightDrawInput, plan: PlanLayer): void => {
  const { camera, theme } = input;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  for (const [color, extra] of [["rgba(255, 255, 255, 0.09)", 1.5], ["#06080c", 0]] as const) {
    ctx.strokeStyle = color;
    for (const street of plan.streets) {
      ctx.lineWidth = Math.max(2, street.width * camera.scale) + extra;
      ctx.beginPath();
      ctx.moveTo(...toScreen(camera, street.a[0], street.a[1]));
      ctx.lineTo(...toScreen(camera, street.b[0], street.b[1]));
      ctx.stroke();
    }
  }
  ctx.strokeStyle = "#0a0c12";
  ctx.lineWidth = Math.max(3, railOffset * 3.4 * camera.scale);
  for (const leg of plan.tracks) {
    ctx.beginPath();
    leg.forEach((point, index) => {
      const [x, y] = toScreen(camera, point[0], point[1]);
      if (index === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }
  for (const [offset, alpha] of [[-railOffset, 0.4], [railOffset, 0.4]] as const) {
    ctx.strokeStyle = `rgba(124, 92, 255, ${alpha})`;
    ctx.lineWidth = 1;
    for (const leg of plan.tracks) {
      ctx.beginPath();
      leg.forEach((point, index) => {
        const prior = leg[Math.max(0, index - 1)]!;
        const next = leg[Math.min(leg.length - 1, index + 1)]!;
        const angle = Math.atan2(next[1] - prior[1], next[0] - prior[0]);
        const [x, y] = toScreen(camera, point[0] - Math.sin(angle) * offset, point[1] + Math.cos(angle) * offset);
        if (index === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }
  }
  ctx.font = `500 9px ${theme.mono}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "top";
  for (const stop of plan.stops) {
    const [x, y] = toScreen(camera, stop.x, stop.y);
    ctx.fillStyle = theme.accentHi;
    ctx.fillRect(Math.round(x) - 1, Math.round(y) - 6, 2, 12);
    if (camera.scale < 6) continue;
    ctx.fillStyle = theme.faint;
    ctx.fillText(stop.id.toUpperCase(), x, y + 9);
  }
};
