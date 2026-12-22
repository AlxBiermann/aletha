/**
 * The optional state machine of a feature map (#1096): one `aletha-states` JSON block under
 * `## Sub-features`, a finite machine and its safety rules. Pure: parses the block, checks every
 * reachable transition against the rules and renders the machine as Mermaid. It judges the
 * declared graph only, never the code. See docs/architecture/verify-skill.md, "State machine
 * maps".
 */
import { z } from "zod";
import { LocatedJsonError, linePath, parseLocatedJson } from "./state-map-json.ts";

/** The first word after the fence that marks the block. */
export const STATE_MAP_FENCE = "aletha-states";

/** Kebab-case only, so a name needs no quoting in a finding, a trace or a Mermaid label. */
const name = z
  .string()
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "must be kebab-case (lowercase letters, digits, hyphens)");

const names = z.array(name).min(1, "must name at least one");

const transitionSchema = z.strictObject({ from: name, event: name, to: name, outcome: name });

/** `event` may produce `outcome` only from the states in `from`; none listed: never. */
const ruleSchema = z.strictObject({
  name,
  event: name,
  outcome: name,
  from: z.array(name),
});

const stateMapSchema = z.strictObject({
  schema: z.literal(1),
  states: names,
  initial: name,
  events: names,
  transitions: z.array(transitionSchema),
  rules: z.array(ruleSchema).min(1, "must hold at least one rule"),
});

/** A state machine with exactly one transition per state and event, and its safety rules. */
export type StateMap = z.infer<typeof stateMapSchema>;
export type StateTransition = z.infer<typeof transitionSchema>;
export type StateRule = z.infer<typeof ruleSchema>;

/** A rule broken by a reachable transition; `trace` is a shortest path to it, it included. */
export interface StateViolation {
  readonly rule: StateRule;
  readonly trace: readonly StateTransition[];
}

/** What `checkStateMap` found: the states no path reaches, and at most one violation per rule. */
export interface StateMapCheck {
  readonly unreachable: readonly string[];
  readonly violations: readonly StateViolation[];
}

/** One problem of the block at its 1-based line in the file. */
export interface StateMapFinding {
  readonly line: number;
  readonly message: string;
}

/** The block as read: the model when it is well-formed, and every finding about it. */
export interface StateMapRead {
  readonly model: StateMap | null;
  readonly findings: readonly StateMapFinding[];
}

/**
 * Walks `model` breadth first from its initial state, transitions in the order they are declared,
 * and judges every transition of a reached state, those back to a visited state included. So the
 * first violation of a rule has a shortest trace, and among equally short ones the one whose
 * transitions come first in the file.
 */
export function checkStateMap({ states, initial, transitions, rules }: StateMap): StateMapCheck {
  const paths = new Map<string, readonly StateTransition[]>([[initial, []]]);
  const judged: (readonly StateTransition[])[] = [];
  // A Map visits the entries added while it is walked: the queue of the breadth-first search.
  for (const [state, path] of paths) {
    for (const transition of transitions.filter(({ from }) => from === state)) {
      const trace = [...path, transition];
      judged.push(trace);
      if (!paths.has(transition.to)) paths.set(transition.to, trace);
    }
  }
  return {
    unreachable: states.filter((state) => !paths.has(state)),
    violations: rules.flatMap((rule) => {
      const trace = judged.find((steps) => breaks(rule, steps.at(-1)));
      return trace === undefined ? [] : [{ rule, trace }];
    }),
  };
}

function breaks(rule: StateRule, last: StateTransition | undefined): boolean {
  if (last?.event !== rule.event || last.outcome !== rule.outcome) return false;
  return !rule.from.includes(last.from);
}

type At = (...path: PropertyKey[]) => number;

/** Repeated names in a list of names at `path`. */
function repeated(list: readonly string[], path: readonly PropertyKey[], at: At) {
  return list.flatMap((item, index) =>
    list.indexOf(item) === index
      ? []
      : [{ line: at(...path, index), message: `names "${item}" twice in ${path.join(".")}` }],
  );
}

/** Names used by `model` that it does not declare; outcomes are declared by the transitions. */
function unknownNames(model: StateMap, at: At): StateMapFinding[] {
  const known = {
    state: new Set(model.states),
    event: new Set(model.events),
    outcome: new Set(model.transitions.map(({ outcome }) => outcome)),
  };
  const check = (kind: keyof typeof known, used: string, path: readonly PropertyKey[]) =>
    known[kind].has(used)
      ? []
      : [{ line: at(...path), message: `${path.join(".")}: unknown ${kind} "${used}"` }];
  return [
    ...check("state", model.initial, ["initial"]),
    ...model.transitions.flatMap(({ from, event, to }, index) => [
      ...check("state", from, ["transitions", index, "from"]),
      ...check("event", event, ["transitions", index, "event"]),
      ...check("state", to, ["transitions", index, "to"]),
    ]),
    ...model.rules.flatMap(({ event, outcome, from }, index) => [
      ...check("event", event, ["rules", index, "event"]),
      ...check("outcome", outcome, ["rules", index, "outcome"]),
      ...from.flatMap((state, i) => check("state", state, ["rules", index, "from", i])),
    ]),
  ];
}

/** Every state and event has exactly one transition. */
function pairFindings({ states, events, transitions }: StateMap, at: At): StateMapFinding[] {
  const pair = (from: string, event: string) => `state "${from}" and event "${event}"`;
  const seen = new Set<string>();
  const ambiguous = transitions.flatMap(({ from, event }, index) => {
    const key = pair(from, event);
    if (!seen.has(key)) {
      seen.add(key);
      return [];
    }
    return [{ line: at("transitions", index), message: `has a second transition for ${key}` }];
  });
  const missing = states.flatMap((state, index) =>
    events
      .filter((event) => !seen.has(pair(state, event)))
      .map((event) => ({
        line: at("states", index),
        message: `has no transition for ${pair(state, event)}; an event that changes nothing stays in the state`,
      })),
  );
  return [...ambiguous, ...missing];
}

/** What the schema cannot say of a parsed model: names are declared once and used as declared. */
function modelFindings(model: StateMap, at: At): StateMapFinding[] {
  const ruleNames = model.rules.map((rule) => rule.name);
  return [
    ...repeated(model.states, ["states"], at),
    ...repeated(model.events, ["events"], at),
    ...repeated(ruleNames, ["rules"], at),
    ...model.rules.flatMap(({ from }, index) => repeated(from, ["rules", index, "from"], at)),
    ...unknownNames(model, at),
    ...pairFindings(model, at),
  ];
}

/** `red → red: clear -[red / block]-> blocked -[red / release]-> clear`. */
function traceText(initial: string, trace: readonly StateTransition[]): string {
  const events = trace.map(({ event }) => event).join(" → ");
  const steps = trace.map(({ event, outcome, to }) => ` -[${event} / ${outcome}]-> ${to}`);
  return `${events}: ${initial}${steps.join("")}`;
}

/** The unreachable states and broken rules of a well-formed `model`, each at its line. */
function checkFindings(model: StateMap, at: At): StateMapFinding[] {
  const { unreachable, violations } = checkStateMap(model);
  return [
    ...unreachable.map((state) => ({
      line: at("states", model.states.indexOf(state)),
      message: `state "${state}" cannot be reached from "${model.initial}"`,
    })),
    ...violations.map(({ rule, trace }) => {
      const last = trace.at(-1);
      const allowed =
        rule.from.length === 0
          ? "in no state"
          : `only in ${rule.from.map((state) => `"${state}"`).join(", ")}`;
      return {
        line: at(
          "transitions",
          model.transitions.findIndex((transition) => transition === last),
        ),
        message: `breaks rule "${rule.name}": "${rule.event}" gives "${rule.outcome}" in "${last?.from ?? ""}", allowed ${allowed}; shortest trace ${traceText(model.initial, trace)}`,
      };
    }),
  ];
}

function schemaFindings(issues: readonly z.core.$ZodIssue[], at: At): StateMapFinding[] {
  return issues.flatMap(({ path, message, ...issue }) => {
    if (issue.code === "unrecognized_keys") {
      return issue.keys.map((key) => ({
        line: at(...path, key),
        message: `${[...path, key].join(".")}: unknown key`,
      }));
    }
    const where = path.length === 0 ? "" : `${path.join(".")}: `;
    return [{ line: at(...path), message: `${where}${message}` }];
  });
}

/**
 * Reads the text between the fences, whose first line is line `firstLine` of the file: JSON, the
 * schema, declared names, one transition per state and event, then the check of `checkStateMap`.
 * A step runs only when the one before found nothing. Findings are sorted by line; `model` is set
 * when only that last check may have found something.
 */
export function readStateMap(text: string, firstLine: number): StateMapRead {
  const found = (findings: StateMapFinding[], model: StateMap | null = null): StateMapRead => ({
    model,
    findings: findings
      .map(({ line, message }) => ({ line, message: `${STATE_MAP_FENCE}: ${message}` }))
      .sort((a, b) => a.line - b.line),
  });
  let json;
  try {
    json = parseLocatedJson(text, firstLine);
  } catch (error) {
    if (!(error instanceof LocatedJsonError)) throw error;
    return found([{ line: error.line, message: error.message }]);
  }
  // A missing key has no line of its own: it is reported where its object starts.
  const at: At = (...path) =>
    json.lines.get(linePath(path)) ?? (path.length === 0 ? firstLine : at(...path.slice(0, -1)));
  const parsed = stateMapSchema.safeParse(json.value);
  if (!parsed.success) return found(schemaFindings(parsed.error.issues, at));
  const model = parsed.data;
  const malformed = modelFindings(model, at);
  return malformed.length > 0 ? found(malformed) : found(checkFindings(model, at), model);
}

/**
 * `model` as a Mermaid `stateDiagram-v2` in declaration order, one label `event / outcome` per
 * transition. States get ids `s0`, `s1`, … so that none reads as a Mermaid keyword (`end`).
 */
export function stateMapMermaid(model: StateMap): string {
  const id = (state: string) => `s${String(model.states.indexOf(state))}`;
  return [
    "stateDiagram-v2",
    ...model.states.map((state) => `  state "${state}" as ${id(state)}`),
    `  [*] --> ${id(model.initial)}`,
    ...model.transitions.map(
      ({ from, event, to, outcome }) => `  ${id(from)} --> ${id(to)}: ${event} / ${outcome}`,
    ),
  ].join("\n");
}
