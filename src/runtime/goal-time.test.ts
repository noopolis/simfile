import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ActorAgenda } from "./goal-agenda.js";
import { activeOn, arrivalOutcome, compileGoal, dayOf, deadlineOn, givesUpAt } from "./goal-time.js";

const H = 3600, DAY = 86_400;

describe("goal time", () => {
  it("reads days from the one world clock and keeps the days a goal repeats on", () => {
    assert.deepEqual([0, DAY - 1, DAY, 7 * DAY + 5].map(dayOf), [0, 0, 1, 7]);
    const weekdays = compileGoal({ at: "work", days: { every: 7, on: [0, 1, 2, 3, 4] } }, 0);
    assert.deepEqual([0, 4, 5, 6, 7, 12].map((day) => activeOn(weekdays, day)), [true, true, false, false, true, false]);
    assert.ok(activeOn(compileGoal({ at: "work" }, 0), 123));
  });

  it("takes the day's by, or the next day's when by comes before not_before, so a goal can cross midnight", () => {
    const night = compileGoal({ at: "home", by: "01:00", not_before: "23:00" }, 0);
    assert.equal(deadlineOn(night, 0), DAY + H);
    assert.equal(deadlineOn(compileGoal({ at: "work", by: "09:00" }, 0), 2), 2 * DAY + 9 * H);
    assert.equal(deadlineOn(compileGoal({ at: "home" }, 0), 0), undefined);
  });

  it("is met by by + late, late after it, and gives up give_up after by (default one hour)", () => {
    const goal = compileGoal({ at: "work", by: "09:00", late: "5m", give_up: "30m" }, 0);
    assert.equal(arrivalOutcome(goal, 9 * H, 9 * H + 300), "met");
    assert.equal(arrivalOutcome(goal, 9 * H, 9 * H + 301), "late");
    assert.equal(givesUpAt(goal, 0, 9 * H), 9 * H + 1800);
    assert.equal(givesUpAt(compileGoal({ at: "home" }, 0), 17 * H, undefined), 18 * H);
  });
});

describe("an actor's agenda", () => {
  it("opens the next goal when the previous one ends, its arrival plus its stay", () => {
    const agenda = new ActorAgenda([compileGoal({ at: "work", by: "09:00", stay: "8h" }, 0), compileGoal({ at: "home" }, 1)]);
    agenda.advance(0, "home");
    const [work, home] = agenda.observe().goals;
    assert.deepEqual([work!.state, work!.opens, work!.by], ["open", 0, 9 * H]);
    assert.deepEqual([home!.state, home!.opens], ["upcoming", undefined]);
    assert.equal(agenda.arrive("work", 8.5 * H)?.kind, "goal.met");
    agenda.advance(8.5 * H, "work");
    assert.equal(agenda.observe().goals[1]!.opens, 16.5 * H);
  });

  it("never rolls a goal to the next day because the previous one ran late", () => {
    const agenda = new ActorAgenda([compileGoal({ at: "work", by: "09:00", stay: "10h" }, 0), compileGoal({ at: "home", by: "18:00", give_up: "3h" }, 1)]);
    agenda.advance(0, "home");
    assert.equal(agenda.arrive("work", 9.5 * H)?.kind, "goal.late");
    agenda.advance(9.5 * H, "work");
    const home = agenda.observe().goals.find((entry) => entry.goal === 1 && entry.day === 0)!;
    assert.deepEqual([home.opens, home.by], [19.5 * H, 18 * H], "it opens after its deadline, and stays due that day");
    agenda.advance(19.5 * H, "work");
    assert.deepEqual(agenda.arrive("home", 19.75 * H), { kind: "goal.late", goal: 1, day: 0, place: "home", by: 18 * H, arrived: 19.75 * H, minutesLate: 105 });
  });

  it("ends a goal missed when the arrival comes exactly at its give-up time", () => {
    const agenda = new ActorAgenda([compileGoal({ at: "work", by: "09:00", give_up: "1h" }, 0)]);
    agenda.advance(0, "home");
    assert.equal(agenda.arrive("work", 10 * H), undefined);
    assert.deepEqual(agenda.advance(10 * H, "work").map((outcome) => outcome.kind), ["goal.missed"]);
  });

  it("meets a goal at once when it opens where the actor already stands", () => {
    const agenda = new ActorAgenda([compileGoal({ at: "home", not_before: "17:00" }, 0)]);
    assert.deepEqual(agenda.advance(0, "home"), []);
    assert.deepEqual(agenda.advance(17 * H, "home").map((outcome) => outcome.kind), ["goal.met"]);
  });

  it("makes each day's instances a day ahead and drops closed ones older than yesterday", () => {
    const agenda = new ActorAgenda([compileGoal({ at: "work", by: "09:00", give_up: "1h" }, 0)]);
    agenda.advance(0, "home");
    assert.deepEqual(agenda.observe().goals.map((entry) => entry.day), [0, 1]);
    assert.deepEqual(agenda.advance(10 * H, "home").map((outcome) => [outcome.kind, outcome.day]), [["goal.missed", 0]]);
    agenda.advance(2 * DAY + 11 * H, "home");
    assert.deepEqual(agenda.observe().goals.map((entry) => [entry.day, entry.state]), [[1, "missed"], [2, "missed"], [3, "upcoming"]]);
  });

  it("requires ordered visits of required waypoints before meeting a goal, while soft waypoints stay optional", () => {
    const agenda = new ActorAgenda([compileGoal({ at: "work", by: "09:00", through: ["market", { at: "cafe", detour: "5m" }, "park"] }, 0)]);
    agenda.advance(0, "work");
    assert.equal(agenda.observe().goals[0]!.state, "open", "standing at destination does not satisfy required waypoints");
    assert.equal(agenda.arrive("work", 8 * H), undefined, "direct arrival without waypoints does not meet the goal");
    agenda.visit("park");
    agenda.visit("market");
    assert.equal(agenda.arrive("work", 8.2 * H), undefined, "visiting required waypoints out of order does not meet the goal");
    agenda.visit("park");
    assert.equal(agenda.arrive("work", 8.5 * H)?.kind, "goal.met", "visiting market then park meets the goal without the soft waypoint");
  });
});
