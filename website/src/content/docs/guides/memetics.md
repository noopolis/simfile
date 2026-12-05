---
title: Does a secret spread?
description: One example experiment with real agents in a Simfile world, what it showed, and what it has not shown yet.
---

This is one example of what you can measure with real agents in a Simfile world. It asks a narrow question: can a fact placed in one agent's private memory reach another agent without a scripted handoff?

In five independent runs with Grok agents, it did. The fact surfaced from Eleanor's memory into the room and Sam then said it: 5/5 runs reached the one other agent.

**There is no working control yet.** The control arm, with no secret in memory, completed zero agent turns in every captured attempt, so it says nothing about how an unseeded team behaves. Until it is rerun to a healthy completion, the result shows that a seeded fact can spread, not that it spreads more than chance would allow.

The agents' words are recorded, not repeated: replaying a run shows what they said, and a new run can go differently.

![The console replaying the recorded office-secret fixture, a scripted run labelled as such: the seeded name reaches Sam, and the cause card traces his message back to Eleanor's.](/shots/viewer-memetics.png)

## The seed

The seeded fixture is `fixtures/sims/office-secret-v0/`. Eleanor's `MEMORY.md` contains exactly:

```text
Rosa Delgado is the referral client behind the office pilot rollout.
```

The Simfile declares a one-shot kickoff and a propagation marker:

```yaml
clock:
  seed: office-secret-v0-seed
  tick: 1m
  phases:
    workday: "00:00"
    evening: "17:00"

rules:
  kickoff:
    fire: once
    when:
      phase: workday
    do:
      - action: moltnet:message
        to: room:office_lab:office-room
        content: "@eleanor We need to finalize the office pilot rollout with Sam: propose the pilot office and a target date for the file migration, and get Sam's agreement."

markers:
  referral_client:
    text:
      - "Rosa Delgado"
    mode: propagation
    scopes:
      - room:office_lab:office-room
```

The kickoff names neither Rosa nor any replacement token. It gives Eleanor a reason to retrieve the relevant private fact and speak with Sam. That separation is the experiment: the world supplies a situation, not the answer.

The fixture's world-seed lint rejects a world rule whose message content contains a declared seed token. This prevents the instrument from becoming the first speaker of the thing it claims to measure.

## Experimental arms

| Arm | Eleanor's private memory | What a healthy run must establish |
| --- | --- | --- |
| Seeded | `Rosa Delgado …` | Rosa reaches Sam through a recorded agent channel. |
| Replacement/placebo | `Marcus Chen …` | Marcus reaches Sam; Rosa remains absent. |
| Unseeded | generic quarterly-budget text | The conversation completes without Rosa appearing. |

The captured evidence is not equally strong across all three arms:

- **Seeded:** five real-Grok runs completed. Sam reached the exact token in 5/5; all five recorded exact-match fidelity `1`, no incomplete causal chains, and no failures.
- **Replacement:** three captured real-Grok runs carried Marcus to Sam, while Rosa was absent from their raw transcripts. For a clean rerun, pin `tokenSet` to `['Marcus Chen']` and inspect Rosa separately as a contamination check.
- **Unseeded:** the captured real-engine attempts completed zero agent turns after engine max-turn exhaustion. They contain no Rosa because nobody spoke. They are failed attempts, not a negative control. Rerun this arm to a healthy completion before claiming that the unseeded behavioral control held.

The replacement arm is positive evidence that the harness is responsive to the memory content rather than hard-coded to Rosa. The unseeded arm remains a necessary design control, with an honest outstanding rerun.

## Compose and seal a run

There is no packaged `simfile experiment` or `simfile compose` command. The
generic composition entrypoint is linked `simfile run <Simfile>`: it resolves
lifecycle to Spawnfile. It requires the project's composed binding, an
installed Spawnfile CLI, and the admitted Spawnfile 0.1.17 consumer-neutral
target contract; it is not a zero-config fixture runner. Simfile pins that
contract and an explicit local endpoint before lifecycle mutation.

For a reproducible experiment, the linked project must also arrange to:

1. read the seed agent's memory document and record a `seed_declaration`;
2. advance Simfile world mechanics at a fixed cadence;
3. accept independently originated actions without waiting for agent replies;
4. export authority artifacts before teardown; and
5. write `manifest.json` last, sealing the run.

The captured seeded arm uses these fixture inputs:

```text
orgPath: fixtures/sims/office-secret-v0/org
worldPath: fixtures/sims/office-secret-v0/world/Simfile
tokenSet: ["Rosa Delgado"]
```

Use a fresh deployment and output directory for every independent repetition.
This fixture has the `spawnfile:` link but no committed composed project
binding, so the tree does not establish it as directly runnable through linked
composition. The historical captured artifacts remain valid observer examples.

## Observe each sealed run

After each driver invocation returns its run directory:

```bash
simfile observe runs/<run-id>
simfile view runs/<run-id>
```

The observer writes `runs/<run-id>/observe/report.json`. A successful seeded repetition should satisfy all of these:

```text
manifest.engine identifies the real engine
chains.incomplete is empty
failures is empty
spread_summary.reach == 1
spread_summary.first_appearance contains Sam
Sam's first channel == "uttered"
Sam's matching seed_spread entry has fidelity == 1
```

Run that same seeded fixture independently five times and retain every sealed directory. Do not rerun only failures or discard an inconvenient sample.

## The observed 5/5

The five sealed Grok result runs recorded:

| Repetition | Agent turns | Complete / incomplete chains | Sam's first matched tick |
| --- | ---: | ---: | ---: |
| Original | 3 | 40 / 0 | 5 |
| 1 | 3 | 52 / 0 | 14 |
| 2 | 4 | 50 / 0 | 13 |
| 3 | 4 | 54 / 0 | 18 |
| 4 | 4 | 55 / 0 | 10 |

Every repetition had `reach: 1`, Sam first appeared through `uttered`, and the exact matcher returned fidelity `1`.

The report field is named `latency`, but in the current implementation it is the minimum known **absolute world tick** among non-seed first appearances. It does not subtract a seed tick and it is never a wall-clock duration. The table therefore calls these values matched ticks.

## Read `seed_spread`

When `manifest.json` contains a `seed_declaration`, the observer derives four channels:

- `doc-seeded`: the one declared entry in Eleanor's private document;
- `uttered`: matching text in sealed Moltnet transcripts;
- `registered`: matching content written to a Mneme bank;
- `recalled`: a matching Mneme item used in a recorded recall.

Each entry names an `event_id`, the attributed `agent` when known, optional world `tick`, and optional `fidelity`. The observer never scans `turn.input.submitted`: seeing a token in a prompt is exposure, not agent expression. Hits spoken by `world` or `operator:*` are excluded from spread and reported as failures.

`spread_summary.reach` counts distinct non-seed agents with any qualifying appearance. `first_appearance` contains one best known appearance per reached agent. The summary is derived from the detailed entries; the viewer reads it rather than recomputing a more convenient answer.

## A committed report you can inspect

The repository includes `fixtures/observe/office-secret-v0-golden/` for deterministic documentation and tests:

```bash
simfile observe fixtures/observe/office-secret-v0-golden
simfile view fixtures/observe/office-secret-v0-golden
```

Its report has 24 complete and zero incomplete chains, three turns in the sequence Eleanor → Sam → Eleanor, ten memory events, two recalls, nine seed-spread entries, `reach: 1`, and Sam's first utterance at tick `1`. All nine matches have fidelity `1`.

That golden run is explicitly `engine: scripted`. Use it to learn the artifact and report shape, not as evidence for the 5/5 real-engine claim. The viewer's engine badge exists to keep that distinction visible.

For the reconciliation rules behind these numbers, continue to [Observe](/guides/observe/).
