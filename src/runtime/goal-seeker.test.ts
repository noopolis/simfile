import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { compileGoalSeeker, decideGoalSeeker, habitKey, learnHabit, type HabitStore, type PublicMap } from "./goal-seeker.js";
import type { AgendaEntry, Situation, TravelOption } from "./goal-types.js";
import type { PlannerAnswer, PlannerLeg } from "./route-planner.js";

const H = 3600;
const work: AgendaEntry = { goal: 0, day: 0, at: "work", opens: 0, by: 9 * H, late: 0, give_up: H, state: "open" };
const situation = (overrides: Partial<Situation> = {}, entry: AgendaEntry = work): Situation => ({
  now: { tick: 100, sim_time: 100 * 60, day: 0 },
  senses: { "sense:agenda": { goals: [entry] }, "sense:here": { place: "home" } },
  notices: [], due: false, refused: [], affordances: ["affordance:go"], ...overrides
});
const options: TravelOption[] = [{ key: "tram", mode: "tram", ticks: 20 }, { key: "walk", mode: "walk", ticks: 30 }];
const map: PublicMap = { secondsPerTick: 60, options: () => options };
const store = (): HabitStore => ({});
const noDraw = () => { throw new Error("a fixed margin draws nothing"); };
const journey = (legs: PlannerLeg[]): PlannerAnswer => ({
  lookup: legs.map((leg) => leg.mode).join(">"), instrument: "planner", snapshot: 0,
  depart: legs[0]!.depart, arrive: legs.at(-1)!.arrive, duration: legs.at(-1)!.arrive - legs[0]!.depart, legs
});
const ride = (line: string, mode: string, depart: number, arrive: number): PlannerLeg[] => [
  { from: "home", to: `${line}-a`, way: "walk", mode: "walk", depart, arrive: depart + 120 },
  { from: `${line}-a`, to: `${line}-b`, way: line, mode, depart: depart + 120, arrive: arrive - 120,
    ride: { line, board: `${line}-a`, alight: `${line}-b`, boards: depart + 120, wait: 0 } },
  { from: `${line}-b`, to: "work", way: "walk", mode: "walk", depart: arrive - 120, arrive }
];
const plannerOf = (answers: Record<string, PlannerAnswer>) => ({ modes: Object.keys(answers), ask: (input: { mode?: string }) => answers[input.mode ?? ""] ?? null });

describe("goal_seeker", () => {
  it("gives the same act for the same sensed situation, whoever asks", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", margin: "10m" });
    const at = (tick: number) => situation({ now: { tick, sim_time: tick * 60, day: 0 } });
    const first = decideGoalSeeker(policy, map, at(509), store(), noDraw);
    assert.deepEqual(first, decideGoalSeeker(policy, map, structuredClone(at(509)), store(), noDraw));
    assert.deepEqual(first, { acts: [{ affordance: "affordance:go", input: { to: "work", route: "tram" } }] });
    // Leave when now >= by - estimate - margin: 09:00 - 20m - 10m is tick 510, so it asks again at the end of 509.
    assert.deepEqual(decideGoalSeeker(policy, map, at(400), store(), noDraw), { acts: [], next: 509 });
  });

  it("weighs declared mode preferences, not travel time only", () => {
    const fast = decideGoalSeeker(compileGoalSeeker({ kind: "goal_seeker", estimate: "habit" }), map, situation({ now: { tick: 600, sim_time: 36_000, day: 0 } }), store(), noDraw);
    assert.deepEqual(fast.acts[0]!.input, { to: "work", route: "tram" });
    const walker = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", modes: { tram: 0.5 } });
    assert.deepEqual(decideGoalSeeker(walker, map, situation({ now: { tick: 600, sim_time: 36_000, day: 0 } }), store(), noDraw).acts[0]!.input, { to: "work", route: "walk" });
    const never = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", modes: { tram: 0, walk: 0 } });
    assert.deepEqual(decideGoalSeeker(never, map, situation(), store(), noDraw), { acts: [] });
  });

  it("starts from its rule of thumb, off by its own error drawn once per goal, never from the map, and lets experience win", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit" });
    const thumb = { ...work, takes: { about: H, error: 0 } };
    // The tram it usually takes is believed to take an hour, so it leaves at 08:00 (asks again at the end of 479).
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, thumb), store(), noDraw), { acts: [], next: 479 });
    const keys: string[] = [];
    const off = (key: string) => { keys.push(key); return 1; };
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, { ...thumb, takes: { about: H, error: 600 } }), store(), off), { acts: [], next: 469 });
    assert.deepEqual(keys, ["0:thumb"], "the misjudgment is keyed by goal, not by day");
    const memory = store();
    memory.habit = new Map([[habitKey("home", "work", "tram"), 20]]);
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, thumb), memory, noDraw), { acts: [], next: 519 }, "habit, once learned, wins");
  });

  it("believes the other ways in proportion to the map, so a rule of thumb never flattens them", () => {
    // The walk takes 10 ticks on the map, the cart 90; "about 12 minutes" is about the walk.
    const ways: TravelOption[] = [{ key: "cart", mode: "cart", ticks: 90 }, { key: "walk", mode: "walk", ticks: 10 }];
    const two: PublicMap = { secondsPerTick: 60, options: () => ways };
    const memory = store();
    const decision = decideGoalSeeker(compileGoalSeeker({ kind: "goal_seeker", estimate: "habit" }), two,
      situation({ now: { tick: 528, sim_time: 528 * 60, day: 0 } }, { ...work, takes: { about: 12 * 60, error: 0 } }), memory, noDraw);
    assert.deepEqual(decision, { acts: [{ affordance: "affordance:go", input: { to: "work", route: "walk" } }] });
    assert.deepEqual([memory.habit!.get(habitKey("home", "work", "walk")), memory.habit!.get(habitKey("home", "work", "cart"))], [12, 108]);
  });

  it("with a planner, weighs each journey's time by its mode preference, so a much faster bus beats a slower tram", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", modes: { tram: 2.2, bus: 1.98 } });
    const planner = plannerOf({
      bus: journey(ride("bus-1", "bus", 9 * H - 600, 9 * H)),
      tram: journey(ride("tram-1", "tram", 9 * H - 2400, 9 * H)),
      walk: journey([{ from: "home", to: "work", way: "walk", mode: "walk", depart: 9 * H - 7200, arrive: 9 * H }])
    });
    // The bus takes 10 minutes and the tram 40: 600 / 1.98 beats 2400 / 2.2, so it leaves at 08:50 (asks again at 529).
    assert.deepEqual(decideGoalSeeker(policy, map, situation(), store(), noDraw, planner), { acts: [], next: 529 });
  });

  it("with a planner, drives a parked car back even late rather than walk away from it on time", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", modes: { car: 2 } });
    const earliest = 101 * 60;
    const planner = plannerOf({
      car: journey([
        { from: "home", to: "lot", way: "walk", mode: "walk", depart: earliest, arrive: earliest + 600 },
        { from: "lot", to: "work", way: "walk", mode: "car", depart: earliest + 660, arrive: 9 * H + 600 }
      ]),
      walk: journey([{ from: "home", to: "work", way: "walk", mode: "walk", depart: 9 * H - 1800, arrive: 9 * H }])
    });
    assert.deepEqual(decideGoalSeeker(policy, map, situation(), store(), noDraw, planner),
      { acts: [{ affordance: "affordance:go", input: { to: "lot", route: "walk", lookup: "walk>car" } }] });
    // Parked right here, it drives straight off.
    const here = plannerOf({ ...Object.fromEntries(planner.modes.map((mode) => [mode, planner.ask({ mode })!])),
      car: journey([{ from: "home", to: "work", way: "walk", mode: "car", depart: earliest, arrive: 9 * H + 600 }]) });
    assert.deepEqual(decideGoalSeeker(policy, map, situation(), store(), noDraw, here),
      { acts: [{ affordance: "affordance:go", input: { to: "work", route: "walk", lookup: "car", mode: "car" } }] });
  });

  it("estimates from its own habit and learns it from each trip", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", learn: 0.5 });
    const memory = store();
    decideGoalSeeker(policy, map, situation(), memory, noDraw);
    assert.deepEqual(memory, {}, "a decision alone keeps no habit");
    learnHabit(memory, habitKey("home", "work", "tram"), 20, 40, policy.learn);
    assert.equal(memory.habit!.get(habitKey("home", "work", "tram")), 30);
    // With a 30-tick habit the tram and the walk tie; the first way wins, and it leaves 30 ticks ahead.
    assert.deepEqual(decideGoalSeeker(policy, map, situation(), memory, noDraw), { acts: [], next: 509 });
  });

  it("does not retry a way the world just refused for that place", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit" });
    const late = { now: { tick: 600, sim_time: 36_000, day: 0 } };
    const refusedTram = situation({ ...late, refused: [{ input: { to: "work", route: "tram" }, code: "no_way" }] });
    assert.deepEqual(decideGoalSeeker(policy, map, refusedTram, store(), noDraw).acts[0]!.input, { to: "work", route: "walk" });
    const elsewhere = situation({ ...late, refused: [{ input: { to: "park", route: "tram" }, code: "no_way" }] });
    assert.deepEqual(decideGoalSeeker(policy, map, elsewhere, store(), noDraw).acts[0]!.input, { to: "work", route: "tram" });
  });

  it("never leaves before its goal opens or more than early ahead", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", margin: "2h" });
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, { ...work, early: 15 * 60 }), store(), noDraw), { acts: [], next: 504 });
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, { ...work, opens: 8 * H, state: "upcoming" }), store(), noDraw), { acts: [], next: 479 });
  });

  it("draws a stochastic margin per trip from its own stream, keyed by goal and day", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit", margin: { uniform: ["0s", "60m"] } });
    assert.equal(policy.stochastic, true);
    const keys: string[] = [];
    const draw = (key: string) => { keys.push(key); return 0.5; };
    assert.deepEqual(decideGoalSeeker(policy, map, situation(), store(), draw), { acts: [], next: 489 });
    assert.deepEqual(keys, ["0:0:margin"]);
  });

  it("does nothing while travelling, without affordance:go, or with no goal elsewhere", () => {
    const policy = compileGoalSeeker({ kind: "goal_seeker", estimate: "habit" });
    const travelling = situation({ senses: { "sense:agenda": { goals: [work] }, "sense:here": { travelling: { from: "home", to: "work" } } } });
    assert.deepEqual(decideGoalSeeker(policy, map, travelling, store(), noDraw), { acts: [] });
    assert.deepEqual(decideGoalSeeker(policy, map, situation({ affordances: [] }), store(), noDraw), { acts: [] });
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, { ...work, at: "home" }), store(), noDraw), { acts: [] });
    assert.deepEqual(decideGoalSeeker(policy, map, situation({}, { ...work, state: "met" }), store(), noDraw), { acts: [] });
  });
});
