// The live panel: loads the real engine, steps the tram-street world as the page
// plays it, draws it, and answers "what caused this?" from recorded cause ids.
import source from '../../../../../examples/tram-street/Simfile?raw';
import { causeChain, clockText, describeEvent, ruleInputs, type Names } from './causes';
import { drawWorld, fitView, hitTest, place, type Placed, type Selection, type View } from './draw';
import { readGeometry, type Geometry } from './geometry';
import { LiveWorld } from './world';
import type { RuntimeTraceEvent } from 'simfile/browser';

const TICKS = 80;
const TICK_MS = 260;
const SHOWN_EVENTS = 6;

type Picked = Selection | { kind: 'event'; id: string };

const el = <T extends HTMLElement>(root: HTMLElement, name: string) => root.querySelector<T>(`[data-${name}]`)!;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const tickOf = (event: RuntimeTraceEvent) => {
  const p = event.payload as { tick?: number } | null;
  return typeof p?.tick === 'number' ? p.tick : undefined;
};

export function livePanel(): void {
  const root = document.querySelector<HTMLElement>('[data-live]');
  if (!root) return;
  const status = el(root, 'status');
  const geometry = readGeometry(source);
  let started = false;
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting) || started) return;
    started = true;
    observer.disconnect();
    import('simfile/browser')
      .then(({ createBrowserWorld }) => run(root, geometry, new LiveWorld(createBrowserWorld, source, geometry, TICKS)))
      .catch((error: unknown) => { status.textContent = `the engine did not load: ${error instanceof Error ? error.message : String(error)}`; });
  }, { rootMargin: '200px' });
  observer.observe(root);
}

function run(root: HTMLElement, geometry: Geometry, world: LiveWorld): void {
  const names: Names = { places: geometry.places, rules: geometry.rules };
  const canvas = el<HTMLCanvasElement>(root, 'canvas');
  const ctx = canvas.getContext('2d')!;
  const play = el<HTMLButtonElement>(root, 'play');
  const scrub = el<HTMLInputElement>(root, 'scrub');
  const clock = el(root, 'clock');
  const seedLabel = el(root, 'seed');
  const eventsList = el(root, 'events');
  const why = el(root, 'why');
  const yaml = el(root, 'yaml');
  const lines = source.split('\n');
  el(root, 'status').innerHTML = '<span class="dot live"></span>live in this page';
  root.classList.add('running');

  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let p = reduced ? 30.999 : 0;
  let playing = !reduced;
  let picked: Picked;
  let view: View = fitView(geometry, 1, 1);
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
    view = fitView(geometry, width, height);
    shownTick = -1;
  };
  new ResizeObserver(resize).observe(canvas);
  resize();

  const setPlaying = (on: boolean) => {
    playing = on;
    play.textContent = on ? 'pause' : 'play';
    play.setAttribute('aria-pressed', String(on));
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

  const chainHtml = (event: RuntimeTraceEvent) => causeChain(event, world.byId).map(({ event: e, depth }) => {
    const t = tickOf(e);
    const inputs = e.kind === 'rule.fired' && t !== undefined ? ruleInputs(e, world.frames[t]?.sample.variables ?? {}) : [];
    return `<li style="--depth:${depth}"><span class="via">${depth ? 'caused by' : 'event'}</span> <b>${e.kind}</b> <small>${esc(e.event_id ?? '')}${t !== undefined ? ` · tick ${t}` : ''}</small>`
      + `<p>${esc(describeEvent(e, names))}${inputs.length ? `<i> (${esc(inputs.join(', '))})</i>` : ''}</p></li>`;
  }).join('');

  const latestFor = (k: number, test: (e: RuntimeTraceEvent) => boolean): RuntimeTraceEvent | undefined => {
    for (let t = k; t >= 0; t--) {
      const found = world.frames[t]?.events.filter(test).at(-1);
      if (found) return found;
    }
    return undefined;
  };

  const renderWhy = (k: number) => {
    const frame = world.frames[k]!;
    let head = '', event: RuntimeTraceEvent | undefined;
    if (!picked) {
      why.innerHTML = '<p class="hint">Click a walker, the tram or an event to see what caused it.</p>';
      highlight([]);
      return;
    }
    if (picked.kind === 'event') {
      event = world.byId.get(picked.id);
    } else if (picked.kind === 'walker') {
      const w = frame.walkers[picked.id]!;
      const doing = w.state === 'riding' ? `riding ${w.body}` : w.state === 'waiting' ? `waiting for the tram at ${w.stop}`
        : w.state === 'walking' ? (w.crowded ? 'walking, held by the crowd' : 'walking') : `at ${names.places[w.place ?? '']?.label ?? 'home'}`;
      head = `<p class="who"><b>${esc(picked.id)}</b> ${esc(doing)}</p>`;
      const id = picked.id;
      event = latestFor(k, (e) => e.actor === id && e.kind !== 'clock.sync');
    } else {
      const b = frame.bodies[picked.id]!;
      head = `<p class="who"><b>${esc(picked.id)}</b> ${b.stop ? `at ${esc(b.stop)}` : `to ${esc(b.nextStop ?? '')}`}, ${b.passengers.length ? `riders: ${esc(b.passengers.join(', '))}` : 'no riders'}</p>`;
      const id = picked.id;
      event = latestFor(k, (e) => (e.payload as { body?: string } | null)?.body === id);
    }
    why.innerHTML = head + (event ? `<ol class="chain">${chainHtml(event)}</ol>` : '<p class="hint">No recorded event yet.</p>');
    highlight(event ? causeChain(event, world.byId).map((s) => s.event) : []);
  };

  const renderEvents = (k: number) => {
    const recent: RuntimeTraceEvent[] = [];
    for (let t = k; t >= 0 && recent.length < SHOWN_EVENTS; t--) {
      const evs = world.frames[t]!.events.filter((e) => e.kind !== 'clock.sync');
      for (let i = evs.length - 1; i >= 0 && recent.length < SHOWN_EVENTS; i--) recent.push(evs[i]!);
    }
    eventsList.innerHTML = recent.map((e) => {
      const on = picked?.kind === 'event' && picked.id === e.event_id ? ' aria-current="true"' : '';
      return `<li><button type="button" data-event="${esc(e.event_id ?? '')}"${on}><span>t${tickOf(e) ?? '?'}</span> ${esc(describeEvent(e, names))}</button></li>`;
    }).join('');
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
    const k = Math.min(Math.floor(p), TICKS - 1);
    const f = p >= TICKS ? 1 : p - Math.floor(p);
    const frame = world.frame(k);
    placed = place(view, frame, f);
    drawWorld(ctx, geometry, view, frame, placed, picked?.kind === 'event' ? undefined : picked);
    const pickKey = JSON.stringify(picked);
    if (k !== shownTick || pickKey !== shownPick) {
      shownTick = k;
      shownPick = pickKey;
      scrub.value = String(k);
      clock.textContent = `tick ${k} / ${TICKS} · ${clockText(frame.sample.sim_time)}`;
      renderEvents(k);
      renderWhy(k);
    }
    requestAnimationFrame(frameLoop);
  };

  play.addEventListener('click', () => {
    restartAt = 0;
    if (p >= TICKS) p = 0;
    setPlaying(!playing);
  });
  scrub.addEventListener('input', () => {
    restartAt = 0;
    setPlaying(false);
    p = Number(scrub.value) + 0.999;
  });
  el(root, 'reseed').addEventListener('click', () => {
    world.reset(`seed-${Math.random().toString(36).slice(2, 8)}`);
    seedLabel.textContent = world.seed;
    picked = undefined;
    p = 0;
    restartAt = 0;
    setPlaying(true);
  });
  eventsList.addEventListener('click', (e) => {
    const id = (e.target as HTMLElement).closest<HTMLElement>('[data-event]')?.dataset.event;
    if (id) picked = { kind: 'event', id };
  });
  canvas.addEventListener('click', (e) => {
    const box = canvas.getBoundingClientRect();
    picked = hitTest(placed, e.clientX - box.left, e.clientY - box.top);
  });
  requestAnimationFrame(frameLoop);
}
