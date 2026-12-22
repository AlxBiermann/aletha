import { describe, expect, it } from "vitest";
import { checkStateMap, stateMapMermaid } from "./index.ts";
import type { StateMap, StateRule, StateTransition } from "./index.ts";

/** A transition as `from event to/outcome`. */
function edge(text: string): StateTransition {
  const [from = "", event = "", target = ""] = text.split(" ");
  const [to = "", outcome = ""] = target.split("/");
  return { from, event, to, outcome };
}

const RULE: StateRule = { name: "no-boom", event: "go", outcome: "boom", from: [] };

function machine(edges: readonly string[], rules: StateRule[] = [RULE]): StateMap {
  const transitions = edges.map(edge);
  return {
    schema: 1,
    states: [...new Set(transitions.map(({ from }) => from))],
    initial: transitions[0]?.from ?? "",
    events: [...new Set(transitions.map(({ event }) => event))],
    transitions,
    rules,
  };
}

/** The events of the trace to each broken rule, with the state it breaks in. */
function traces(model: StateMap): string[] {
  return checkStateMap(model).violations.map(
    ({ rule, trace }) =>
      `${rule.name}: ${trace.map(({ event }) => event).join(" ")} in ${trace.at(-1)?.from ?? ""}`,
  );
}

describe("reachable transitions", () => {
  it("ends on cycles and finds nothing in a safe machine", () => {
    const model = machine(["a go b/ok", "a back a/ok", "b go a/ok", "b back a/ok"]);
    expect(checkStateMap(model)).toEqual({ unreachable: [], violations: [] });
  });

  it("judges an edge back to a visited state", () => {
    const model = machine(["a go b/ok", "b go c/ok", "c go a/boom"]);
    expect(traces(model)).toEqual(["no-boom: go go go in c"]);
  });

  it("judges an edge that stays in its state", () => {
    expect(traces(machine(["a go a/boom"]))).toEqual(["no-boom: go in a"]);
  });

  it("reports an unreachable state, never a violation in it", () => {
    const model = machine(["a go a/ok", "b go b/boom", "c go b/ok"]);
    expect(checkStateMap(model)).toEqual({ unreachable: ["b", "c"], violations: [] });
  });

  it("picks the shortest trace, though a longer one is declared first", () => {
    const model = machine([
      ...["a long b/ok", "a short d/ok", "a go a/ok"],
      ...["b long c/ok", "b short c/ok", "b go b/ok"],
      ...["c long c/ok", "c short c/ok", "c go a/boom"],
      ...["d long d/ok", "d short d/ok", "d go a/boom"],
    ]);
    expect(traces(model)).toEqual(["no-boom: short go in d"]);
  });

  it("breaks a tie by the order the transitions are declared in", () => {
    const left = ["a left b/ok", "a right c/ok", "a go a/ok"];
    const right = ["a right c/ok", "a left b/ok", "a go a/ok"];
    const rest = [
      ...["c go a/boom", "c left c/ok", "c right c/ok"],
      ...["b go a/boom", "b left b/ok", "b right b/ok"],
    ];
    expect(traces(machine([...left, ...rest]))).toEqual(["no-boom: left go in b"]);
    expect(traces(machine([...right, ...rest]))).toEqual(["no-boom: right go in c"]);
  });

  it("allows the outcome in the listed states only and judges every rule", () => {
    const edges = ["a go b/boom", "b go a/boom"];
    const only = (from: string) => ({ ...RULE, name: `only-${from}`, from: [from] });
    expect(traces(machine(edges, [only("a"), only("b"), { ...RULE, from: ["a", "b"] }]))).toEqual([
      "only-a: go go in b",
      "only-b: go in a",
    ]);
  });
});

describe("stateMapMermaid", () => {
  it("gives every state an id that is no Mermaid keyword", () => {
    expect(stateMapMermaid(machine(["end go note/ok", "note go end/boom"]))).toBe(
      [
        "stateDiagram-v2",
        '  state "end" as s0',
        '  state "note" as s1',
        "  [*] --> s0",
        "  s0 --> s1: go / ok",
        "  s1 --> s0: go / boom",
      ].join("\n"),
    );
  });
});
