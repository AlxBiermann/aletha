import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkStateMap, guardStop, readFeatureMapStates } from "@aletha/core";
import type { StateMap, StateTransition, StopState } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../testing/index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const SKILL = join(REPO_ROOT, "fixtures/verify-skill/verify-ok");
const ORDER = readFileSync(
  join(REPO_ROOT, "fixtures/map-states/repo/.agents/skills/verify-shop/features/order.md"),
  "utf8",
);
const BLOCK = ORDER.slice(ORDER.indexOf("```aletha-states"), ORDER.indexOf("\n## How to get"));

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-map-states-test-"));
  temps.push(dir);
  return dir;
}

function aletha(cwd: string, ...args: string[]) {
  const { status, output } = runCli(args, { cwd });
  return { code: status, lines: output.trimEnd().split("\n") };
}

/** A copy of the valid verify skill whose one feature map is `map`. */
function skillWith(map: string): string {
  const parent = temp();
  cpSync(SKILL, join(parent, "verify-ok"), { recursive: true });
  writeFileSync(join(parent, "verify-ok/features/counter.md"), map);
  return parent;
}

/** What `map lint`, `verify lint` and `map states` say of `map`: `<line> <message>` per finding. */
function findingsOf(map: string) {
  const cwd = skillWith(map);
  const file = "verify-ok/features/counter.md";
  const found = (...args: string[]) => {
    const { code, lines } = aletha(cwd, ...args);
    const findings = lines.filter((line) => line.startsWith(`${file}:`));
    return { code, findings: findings.map((line) => line.slice(file.length + 1)) };
  };
  return {
    lint: found("map", "lint", "verify-ok/features"),
    verify: found("verify", "lint", "verify-ok"),
    states: found("map", "states", file),
  };
}

/** `ORDER` with `from`, which it holds exactly once, replaced by `to`. */
function edited(from: string, to: string): string {
  expect(ORDER.split(from)).toHaveLength(2);
  return ORDER.replace(from, () => to);
}

/** The 1-based line of the first line of `map` holding `text`. */
const lineOf = (map: string, text: string): number =>
  map.split("\n").findIndex((line) => line.includes(text)) + 1;

const TRANSITION = '"from": "shipped", "event": "cancel", "to": "shipped", "outcome": "refuse"';

/** Each fault: the change, the text whose line is named, and what is said of it. */
const FAULTS: readonly (readonly [string, string, string, string, string])[] = [
  ["broken JSON", '"initial": "open",', '"initial": open,', "open,", 'unexpected "open,"'],
  ["a missing comma", '"schema": 1,', '"schema": 1', '"states"', 'expected "," or "}"'],
  ["a repeated key", '"schema": 1,', '"schema": 1, "schema": 1,', '"schema"', "twice"],
  ["another schema", '"schema": 1,', '"schema": 2,', '"schema"', "schema: "],
  ["a missing key", '"initial": "open",', "", '{\n  "schema"', "initial: "],
  ["an unknown key", '"schema": 1,', '"schema": 1, "guard": 1,', '"schema"', "guard: unknown key"],
  ["a name that is no kebab-case", '"charge"', '"a;b"', '"a;b"', "must be kebab-case"],
  ["a repeated state", '"shipped"],', '"shipped", "open"],', '"states"', 'names "open" twice'],
  ["an unknown initial state", '"initial": "open"', '"initial": "new"', '"new"', 'state "new"'],
  [
    "an unknown target",
    '"to": "shipped", "outcome": "send"',
    '"to": "gone", "outcome": "send"',
    '"gone"',
    'unknown state "gone"',
  ],
  ["an unknown event", '"event": "ship", "outcome"', '"event": "x", "outcome"', '"x"', 'event "x"'],
  [
    "an outcome no transition gives",
    '"outcome": "refund", "from"',
    '"outcome": "refnd", "from"',
    '"refnd"',
    'unknown outcome "refnd"',
  ],
  [
    "an ambiguous transition",
    `{ ${TRANSITION} }`,
    `{ ${TRANSITION} },\n    { "from": "shipped", "event": "cancel", "to": "open", "outcome": "ignore" }`,
    '"to": "open", "outcome": "ignore" }\n',
    "second transition",
  ],
  [
    "a missing transition",
    `,\n    { ${TRANSITION} }`,
    "",
    '"states"',
    'no transition for state "shipped" and event "cancel"',
  ],
  [
    "an unreachable state",
    '"to": "shipped", "outcome": "send"',
    '"to": "open", "outcome": "send"',
    '"states"',
    'state "shipped" cannot be reached from "open"',
  ],
  [
    "a broken rule",
    TRANSITION,
    '"from": "shipped", "event": "cancel", "to": "open", "outcome": "refund"',
    '"shipped", "event": "cancel"',
    'breaks rule "refund-only-unsent-orders": "cancel" gives "refund" in "shipped", allowed only in "paid"; shortest trace pay → ship → cancel: open -[pay / charge]-> paid -[ship / send]-> shipped -[cancel / refund]-> open',
  ],
];

describe("feature map contract", () => {
  it("accepts a map with a model, without one and with other code fences", () => {
    const plain = ORDER.replace(BLOCK, "");
    const fenced = ORDER.replace(
      BLOCK,
      `\`\`\`json\n{ "states": \n\`\`\`\n\n~~~~md\n${BLOCK}~~~~\n`,
    );
    const clean = { code: 0, findings: [] };
    expect(findingsOf(ORDER)).toEqual({ lint: clean, verify: clean, states: clean });
    for (const map of [plain, fenced]) {
      const { lint, verify, states } = findingsOf(map);
      expect({ lint, verify }).toEqual({ lint: clean, verify: clean });
      expect(states).toEqual({ code: 1, findings: [] });
    }
  });

  it.each(FAULTS)("rejects %s at its line", (_, from, to, marker, message) => {
    const map = edited(from, to);
    const line = map.slice(0, map.lastIndexOf(marker.trimEnd())).split("\n").length;
    const { lint, verify, states } = findingsOf(map);
    expect(lint.code).toBe(1);
    const here = lint.findings.filter((finding) =>
      finding.startsWith(`${String(line)} aletha-states: `),
    );
    expect(here.join("\n")).toContain(message);
    expect(verify).toEqual(lint);
    expect(states).toEqual(lint);
  });

  it("rejects a second, a misplaced and an unterminated block", () => {
    const second = ORDER.replace(BLOCK, `${BLOCK}\n${BLOCK}`);
    const first = lineOf(ORDER, "```aletha-states");
    const again = first + BLOCK.split("\n").length;
    const misplaced = `${ORDER.replace(BLOCK, "")}\n${BLOCK}`;
    const open = `${ORDER.replace(BLOCK, "").trimEnd()}\n\n\`\`\`aletha-states\n{}\n`;
    const cases = [
      [
        second,
        `${String(again)} aletha-states: a second block; a feature map has at most one (line ${String(first)})`,
      ],
      [
        misplaced,
        `${String(lineOf(misplaced, "```aletha-states"))} aletha-states: the block belongs under "## Sub-features"`,
      ],
      [
        open,
        `${String(lineOf(open, "```aletha-states"))} aletha-states: the block is not closed by a fence`,
      ],
    ] as const;
    for (const [map, finding] of cases) {
      const { lint, verify, states } = findingsOf(map);
      expect(lint.code).toBe(1);
      expect(lint.findings).toContain(finding);
      expect(verify).toEqual(lint);
      expect(states).toEqual(lint);
    }
  });

  it("makes a recorded run stale when only the valid model changes", () => {
    const parent = skillWith(ORDER);
    cpSync(join(REPO_ROOT, "fixtures/verify-skill/app"), join(parent, "app"), { recursive: true });
    writeFileSync(
      join(parent, "verify-ok/drivers/counter.mjs"),
      "export default async function drive() {}\n",
    );
    const drive = ["counter", "--skill", "verify-ok", "--root", "app", "--record"];
    expect(aletha(parent, "verify", "drive", ...drive).code).toBe(0);
    const verified = ["verify", "lint", "verify-ok", "--require-verified"];
    expect(aletha(parent, ...verified)).toEqual({
      code: 0,
      lines: ["verify lint ok: verify-ok (1 feature(s), 1 verified)"],
    });
    const file = join(parent, "verify-ok/features/counter.md");
    writeFileSync(file, readFileSync(file, "utf8").replaceAll('"charge"', '"collect"'));
    expect(aletha(parent, "map", "states", file).code).toBe(0);
    const { code, lines } = aletha(parent, ...verified);
    expect(code).toBe(1);
    expect(lines[0]).toContain("status verified without a recorded passing run of these files");
  });

  it("refuses a file it cannot read", () => {
    expect(aletha(temp(), "map", "states", "nope.md")).toMatchObject({
      code: 1,
      lines: ["map states: cannot read nope.md", expect.stringContaining("ENOENT")],
    });
  });
});

const HOOK_STOP = readFileSync(
  join(REPO_ROOT, ".agents/skills/verify-aletha/features/hook-stop.md"),
  "utf8",
);
const THIRD_RED =
  '"from": "blocked-twice", "event": "red", "to": "hand-over-requested", "outcome": "hand-over"';
const EARLY_RELEASE =
  '"from": "blocked-twice", "event": "red", "to": "clear", "outcome": "release"';

/** The checked-in model, or a copy of the map with `edit` applied. */
function stopModel(edit: (map: string) => string = (map) => map): StateMap {
  const { model } = readFeatureMapStates(edit(HOOK_STOP));
  if (model === null) throw new Error("hook-stop.md holds no well-formed model");
  return model;
}

/**
 * Feeds `events` to the real guard within the model's bounds: one session, no `active`, three
 * rounds, the same red report each time. Returns each decision's outcome and the last state.
 */
function replay(events: readonly string[]): { outcomes: string[]; saved: StopState | null } {
  let saved: StopState | null = null;
  const outcomes = events.map((event) => {
    const { block, next } = guardStop({}, { green: event === "green", hash: "same" }, saved, 3);
    saved = next;
    if (!block) return "release";
    return next?.handoff === true ? "hand-over" : "block";
  });
  return { outcomes, saved };
}

/** The model's name for a state the guard saved. */
function stateName(saved: StopState | null): string {
  if (saved === null) return "clear";
  if (saved.handoff) return "hand-over-requested";
  return saved.blocks === 1 ? "blocked-once" : "blocked-twice";
}

/** A path of transitions from the initial state to each reachable state. */
function paths(model: StateMap): Map<string, readonly StateTransition[]> {
  const found = new Map<string, readonly StateTransition[]>([[model.initial, []]]);
  for (const [state, path] of found) {
    for (const transition of model.transitions.filter(({ from }) => from === state)) {
      if (!found.has(transition.to)) found.set(transition.to, [...path, transition]);
    }
  }
  return found;
}

describe("stop guard replay", () => {
  it("agrees with guardStop on all eight edges", () => {
    const model = stopModel();
    const reached = paths(model);
    const real = model.transitions.map(({ from, event }) => {
      const before = (reached.get(from) ?? []).map((step) => step.event);
      expect(stateName(replay(before).saved)).toBe(from);
      const { outcomes, saved } = replay([...before, event]);
      return { from, event, to: stateName(saved), outcome: outcomes.at(-1) };
    });
    expect(real).toHaveLength(8);
    expect(model.transitions).toEqual(real);
  });

  it("finds the early release of #343 in a copy, where the real guard asks for the hand-over", () => {
    expect(HOOK_STOP.split(THIRD_RED)).toHaveLength(2);
    const { unreachable, violations } = checkStateMap(
      stopModel((map) => map.replace(THIRD_RED, EARLY_RELEASE)),
    );
    expect(unreachable).toEqual(["hand-over-requested"]);
    expect(violations.map(({ rule }) => rule.name)).toEqual([
      "red-is-released-only-after-the-hand-over",
    ]);
    const trace = violations[0]?.trace ?? [];
    expect(trace.map(({ event }) => event)).toEqual(["red", "red", "red"]);
    expect(trace.map(({ outcome }) => outcome)).toEqual(["block", "block", "release"]);
    expect(replay(["red", "red", "red"]).outcomes).toEqual(["block", "block", "hand-over"]);
  });
});
