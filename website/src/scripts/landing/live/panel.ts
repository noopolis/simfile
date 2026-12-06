// The live panel: loads the real engine, steps the small-town world as the page
// plays it, draws it, and answers "what caused this?" from recorded cause ids.
import { PlanMapBase } from '../../../../../src/plan-map/index.ts';
import { causeGapNote, type CauseNode } from '../../../../../src/cause-tree/causeTree.ts';
import { causeChain, causeTreeOf, clockText, describeEvent, ruleInputs, type Names } from './causes';
import { drawWorld, fitView, hitTest, layoutFor, place, type Canvas, type Placed, type Selection, type View } from './draw';
import { example } from './example';
import { readGeometry, type Geometry } from './geometry';
import { LiveWorld } from './world';
import type { RuntimeTraceEvent } from 'simfile/browser';

const TICKS = 80;
const TICK_MS = 260;

type Picked = Selection | { kind: 'event'; id: string };

const el = <T extends HTMLElement>(root: HTMLElement, name: string) => root.querySelector<T>(`[data-${name}]`)!;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tickOf = (event: RuntimeTraceEvent) => {
  const p = event.payload as { tick?: number } | null;
  return typeof p?.tick === 'number' ? p.tick : undefined;
};

/** The file tabs: the Simfile, and the map file it references. Arrow keys move between them. */
function fileTabs(root: HTMLElement): void {
  const tabs = [...root.querySelectorAll<HTMLButtonElement>('[data-tab]')];
  const show = (index: number, focus = false) => tabs.forEach((tab, i) => {
    const on = i === index;
    tab.setAttribute('aria-selected', String(on));
    tab.tabIndex = on ? 0 : -1;
    root.querySelector<HTMLElement>(`[data-pane="${i}"]`)!.hidden = !on;
    root.querySelector<HTMLElement>(`[data-file-link="${i}"]`)!.hidden = !on;
    if (on && focus) tab.focus();
  });
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => show(i));
    tab.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') show((i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length, true);
    });
  });
}

export function livePanel(): void {
  const root = document.querySelector<HTMLElement>('[data-live]');
  if (!root) return;
  fileTabs(root);
  const status = el(root, 'status');
  const geometry = readGeometry(example.source, example.files);
  let started = false;
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting) || started) return;
    started = true;
    observer.disconnect();
    import('simfile/browser')
      .then(({ createBrowserWorld }) => run(root, geometry, new LiveWorld(createBrowserWorld, example.source, geometry, TICKS, example.files)))
      .catch((error: unknown) => { status.textContent = `the engine did not load: ${error instanceof Error ? error.message : String(error)}`; });
  }, { rootMargin: '200px' });
  observer.observe(root);
}

function run(root: HTMLElement, geometry: Geometry, world: LiveWorld): void {
  const names: Names = { places: geometry.places, rules: geometry.rules };
  const canvas = el<HTMLCanvasElement>(root, 'canvas');
  const ctx = canvas.getContext('2d')!;
  const play = el<HTMLButtonElement>(root, 'play');
  const mark = el(root, 'mark');
  const scrub = el<HTMLInputElement>(root, 'scrub');
  const clock = el(root, 'clock');
  const seedLabel = el(root, 'seed');
  const why = el(root, 'why');
  const yaml = el(root, 'yaml');
  const barsRoot = el(root, 'bars');
  const lines = example.source.split('\n');
  el(root, 'status').textContent = 'live in this page';
  el(root, 'dot').classList.add('live');
  el(root, 'end').textContent = `tick ${TICKS - 1}`;
  root.classList.add('running');

  const bars = Array.from({ length: TICKS }, (_, t) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pending';
    button.dataset.tick = String(t);
    button.setAttribute('aria-label', `tick ${t}`);
    button.appendChild(document.createElement('i'));
    barsRoot.appendChild(button);
    return button;
  });
  let barsMax = 1;
  const fillBars = () => {
    const counts = world.frames.map((frame) => frame.events.filter((e) => e.kind !== 'clock.sync').length);
    barsMax = Math.max(1, ...counts);
    bars.forEach((bar, t) => {
      const count = counts[t - world.first];
      const gone = t < world.first;
      bar.classList.toggle('pending', count === undefined);
      bar.disabled = gone;
      bar.firstElementChild!.setAttribute('style', `height:${count ? 14 + 86 * count / barsMax : 4}%`);
      bar.title = gone ? `tick ${t}: dropped to keep memory bounded` : count === undefined ? `tick ${t}: not run yet` : `tick ${t}: ${count} events`;
    });
    scrub.min = String(world.first);
    el(root, 'status').textContent = world.dropped ? `live in this page · ticks before ${world.first} dropped` : 'live in this page';
  };
  let filled = 0;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let p = reduced ? 30.999 : 0;
  let playing = !reduced;
  let picked: Picked;
  let view: View = fitView(geometry, 1, 1);
  const surface: Canvas = { base: new PlanMapBase(), dpr: 1, height: 1, layout: layoutFor(geometry), obstacles: [], width: 1 };
  const insets = [...root.querySelectorAll<HTMLElement>('.live-map .inset')];
  let placed: Placed = { walkers: {}, bodies: {} };
  let shownTick = -1, shownPick = '', restartAt = 0, last = performance.now();

  scrub.max = String(TICKS - 1);
  seedLabel.textContent = world.seed;

  const resize = () => {
    const dpr = devicePixelRatio || 1;
    const { width, height } = canvas.getBoundingClientRect();
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const box = canvas.getBoundingClientRect();
    const obstacles = insets.map((inset) => {
      const r = inset.getBoundingClientRect();
      const [x0, y0, x1, y1] = [r.left - box.left - 4, r.top - box.top - 4, r.right - box.left + 4, r.bottom - box.top + 4];
      return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as [number, number][];
    });
    Object.assign(surface, { dpr, height, obstacles, width });
    view = fitView(geometry, width, height);
    shownTick = -1;
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  const setPlaying = (on: boolean) => {
    playing = on;
    play.textContent = on ? 'pause' : 'play';
    play.setAttribute('aria-pressed', String(on));
    mark.querySelector('.seed-mark')?.classList.toggle('is-running', on);
  };
  setPlaying(playing);

  const lineOf = (section: string, key: unknown): number => {
    const start = lines.findIndex((l) => l.startsWith(`${section}:`));
    if (start < 0 || key === undefined) return -1;
    return lines.findIndex((l, i) => i > start && l.startsWith(`  ${String(key)}:`));
  };
  const highlight = (events: RuntimeTraceEvent[]) => {
    yaml.querySelectorAll('.hl').forEach((n) => n.classList.remove('hl'));
    const marks = events.flatMap((event) => {
      const pl = (event.payload ?? {}) as Record<string, unknown>;
      if (event.kind === 'rule.fired') return [lineOf('rules', pl.rule)];
      if (event.kind === 'presence.left') return [lineOf('routes', pl.route)];
      if (event.kind.startsWith('service.')) return [lineOf('services', pl.service)];
      return [];
    }).filter((i) => i >= 0);
    marks.forEach((i) => yaml.querySelector(`[data-line="${i}"]`)?.classList.add('hl'));
    const first = yaml.querySelector<HTMLElement>(`[data-line="${marks[0]}"]`);
    if (first) yaml.scrollTo({ top: first.offsetTop - yaml.clientHeight / 3, behavior: reduced ? 'auto' : 'smooth' });
  };

  const latestFor = (k: number, test: (e: RuntimeTraceEvent) => boolean): RuntimeTraceEvent | undefined => {
    for (let t = k; t >= 0; t--) {
      const found = world.frameAt(t)?.events.filter(test).at(-1);
      if (found) return found;
    }
    return undefined;
  };

  const gap = (node: { truncated: number; withheld: number }) => {
    const note = causeGapNote(node);
    return note ? ` <i class="cause-gap">(${esc(note)})</i>` : '';
  };
  const causeList = (nodes: readonly CauseNode<RuntimeTraceEvent>[]): string => nodes.length
    ? `<ul class="cause-tree">${nodes.map((node) => `<li>${esc(node.event.kind)}${node.event.kind === 'rule.fired' ? ` ${esc(String((node.event.payload as { rule?: string } | null)?.rule ?? ''))}` : ''}${gap(node)}${causeList(node.children)}</li>`).join('')}</ul>`
    : '';

  const card = (event: RuntimeTraceEvent | undefined, who: string) => {
    if (!event) {
      why.innerHTML = '<p class="hint">Nothing has happened yet. Press play or click a bar.</p>';
      highlight([]);
      return;
    }
    const steps = causeChain(event, world.byId);
    const t = tickOf(event);
    const inputs = event.kind === 'rule.fired' && t !== undefined ? ruleInputs(event, world.frameAt(t)?.sample.variables ?? {}) : [];
    const root = causeTreeOf(event, world.byId);
    why.innerHTML = `<div class="event-meta"><span class="event-tag">event</span><span>${t !== undefined ? `tick ${t} · ` : ''}${clockText(event.sim_time ?? 0)}</span>${who}</div>`
      + `<p class="event-title">${esc(describeEvent(event, names))}${inputs.length ? ` <i>(${esc(inputs.join(', '))})</i>` : ''}</p>`
      + `<div class="event-cause"><span>${root.children.length > 1 ? 'causes:' : 'cause:'}</span> ${root.children.length ? causeList(root.children) : 'none recorded'}${gap(root)}</div>`;
    highlight(steps.map((step) => step.event));
  };

  const renderWhy = (k: number) => {
    const frame = world.frameAt(k) ?? world.frame(k);
    if (!picked || picked.kind === 'event') {
      const event = picked?.kind === 'event' ? world.byId.get(picked.id) : latestFor(k, (e) => e.kind !== 'clock.sync');
      card(event, '');
      return;
    }
    if (picked.kind === 'walker') {
      const w = frame.walkers[picked.id]!;
      const doing = w.state === 'riding' ? `riding ${w.body}` : w.state === 'waiting' ? `waiting at ${w.stop}`
        : w.state === 'walking' ? (w.crowded ? 'held by the crowd' : 'walking') : `at ${names.places[w.place ?? '']?.label ?? 'home'}`;
      const id = picked.id;
      card(latestFor(k, (e) => e.actor === id && e.kind !== 'clock.sync'), `<span>· <b>${esc(id)}</b> ${esc(doing)}</span>`);
      return;
    }
    const b = frame.bodies[picked.id]!;
    const id = picked.id;
    card(latestFor(k, (e) => (e.payload as { body?: string } | null)?.body === id),
      `<span>· <b>${esc(id)}</b> ${b.passengers.length ? `${b.passengers.length} aboard` : 'no riders'}</span>`);
  };

  const frameLoop = (now: number) => {
    const dt = Math.max(0, Math.min(now - last, 100));
    last = now;
    if (playing) {
      p += dt / TICK_MS;
      if (p >= TICKS) { p = TICKS; setPlaying(false); restartAt = now + 2600; }
    } else if (restartAt && now >= restartAt) {
      restartAt = 0; p = 0; setPlaying(true);
    }
    if (p < world.first) p = world.first;
    const k = Math.min(Math.floor(p), TICKS - 1);
    const f = p >= TICKS ? 1 : p - Math.floor(p);
    const frame = world.frame(k);
    if (world.stepped + world.first !== filled) {
      filled = world.stepped + world.first;
      fillBars();
    }
    placed = place(view, frame, f, geometry, surface.layout);
    drawWorld(ctx, surface, geometry, view, frame, placed, picked?.kind === 'event' ? undefined : picked);
    const pickKey = JSON.stringify(picked);
    if (k !== shownTick || pickKey !== shownPick) {
      bars[shownTick]?.classList.remove('now');
      bars.forEach((bar, t) => bar.classList.toggle('past', t < k));
      bars[k]?.classList.add('now');
      shownTick = k;
      shownPick = pickKey;
      scrub.value = String(k);
      clock.textContent = `tick ${k} · ${clockText(frame.sample.sim_time)}`;
      renderWhy(k);
    }
    requestAnimationFrame(frameLoop);
  };

  const seek = (tick: number) => {
    restartAt = 0;
    setPlaying(false);
    p = tick + 0.999;
  };
  play.addEventListener('click', () => {
    restartAt = 0;
    if (p >= TICKS) p = 0;
    setPlaying(!playing);
  });
  scrub.addEventListener('input', () => seek(Number(scrub.value)));
  barsRoot.addEventListener('click', (e) => {
    const tick = (e.target as HTMLElement).closest<HTMLElement>('[data-tick]')?.dataset.tick;
    if (tick !== undefined) {
      picked = undefined;
      seek(Number(tick));
    }
  });
  el(root, 'reseed').addEventListener('click', () => {
    world.reset(`seed-${Math.random().toString(36).slice(2, 8)}`);
    seedLabel.textContent = world.seed;
    picked = undefined;
    p = 0;
    filled = -1;
    restartAt = 0;
    setPlaying(true);
  });
  canvas.addEventListener('click', (e) => {
    const box = canvas.getBoundingClientRect();
    picked = hitTest(placed, e.clientX - box.left, e.clientY - box.top);
  });
  requestAnimationFrame(frameLoop);
}
