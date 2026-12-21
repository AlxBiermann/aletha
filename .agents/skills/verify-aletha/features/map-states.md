---
covers:
  - "packages/core/src/state-map*"
  - "packages/cli/src/map/states*"
  - "fixtures/map-states/**"
last_verified: 2026-12-22
status: verified
---

# map states

## Sub-features

- A feature map may hold one `aletha-states` fenced JSON block under `## Sub-features`: a finite
  state machine (`schema` 1, `states`, `initial`, `events`, `transitions` of `from`, `event`, `to`,
  `outcome`) and its `rules` (`name`, `event`, `outcome`, `from`: that event may give that outcome
  only in the states of `from`; an empty list means never). Names are kebab-case. Format, example
  and limits: `docs/architecture/verify-skill.md`, "State machine maps".
- `aletha map states <map.md>` walks the machine breadth first from `initial` and judges every
  reachable transition, those back to a visited state included. Exit 0 with
  `map states ok: <map.md>: 3 state(s), 9 transition(s), 2 rule(s)`.
- `--mermaid` prints a `stateDiagram-v2` instead of the counts, in declaration order: states with
  ids `s0`, `s1`, …, the initial state, one `event / outcome` label per transition.
- Findings, exit 1, one `file:line message` line each, then a count: text that is no JSON or repeats
  a key, a schema problem, a name declared twice or not at all, a second or a missing transition for
  a state and event, a state no path reaches, and a broken rule with its name and a shortest event
  trace from the initial state (ties: the transitions declared first). JSON, schema, names and
  transitions, and the walk are steps: a step runs only when the one before found nothing. One
  finding per broken rule. A transition of an unreachable state breaks no rule.
- Also findings: a second block, a block in another section, a block no fence closes.
- `aletha map lint` and `aletha verify lint` report the same findings and accept a map without a
  block; `map states` refuses such a map.

## How to get to it (user POV)

Run `aletha map states .agents/skills/verify-web/features/order.md`, and with `--mermaid` paste the
output into a Mermaid block of a PR. During development the command is
`node packages/cli/src/bin.ts map states <map.md>`.

## Driving it with the CLI harness

Run `node .agents/skills/verify-aletha/scripts/drive.mjs map-states`. In a temp copy of
`fixtures/map-states/repo/` (a `verify-shop` skill whose `order.md` models an order) it asserts the
whole output and that the map stays byte for byte: the counts; the diagram; after one transition is
changed to refund a shipped order, exit 1 with the rule, the line and the trace
`pay → ship → cancel`, the same without a diagram for `--mermaid`, and from `map lint`; after
sending an order no longer reaches `shipped`, only the unreachable state; without the block, the
refusal here and `map lint ok`.

## Gotchas

- It checks the declared graph, not the code: a finding is a fault of the model until a replay
  against the code shows the same. The `stop guard replay` tests in
  `packages/cli/src/map/states.test.ts` do that for the first model, in `hook-stop.md`.
- A misspelt or differently cased fence, or a block indented by four spaces, is ordinary code: `map
lint` says nothing, `map states` refuses the map as one without a machine.
- An outcome is declared by the transition that gives it, so a rule naming an outcome no transition
  gives is refused as a misspelling.
- The fence rules are those of `packages/core/src/feature-map-fence.ts`, shared with the
  placeholder check: a block inside a longer fence is text.
- `packages/core/src/state-map-json.ts` reads the JSON itself, since `JSON.parse` names no line.
