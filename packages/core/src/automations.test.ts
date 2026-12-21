import { describe, expect, it } from "vitest";
import {
  AGENT_AUTOMATIONS,
  AUTOMATION_NAMES,
  AutomationsError,
  automation,
  parseAutomations,
} from "./index.ts";

const AGENT = { command: ["claude", "-p"], timeoutMinutes: 45 };
const BUDGET = { perRunTokens: 2000, perDayTokens: 6000 };

function issuesOf(input: unknown): readonly string[] {
  try {
    parseAutomations(input);
  } catch (error) {
    if (error instanceof AutomationsError) return error.issues;
    throw error;
  }
  return [];
}

/** The key of each problem of a valid file with `change` applied. */
function refusedKeys(change: object): string[] {
  const valid = {
    schema: 1,
    agent: AGENT,
    budget: BUDGET,
    automations: { maps: { enabled: true } },
  };
  expect(issuesOf(valid)).toEqual([]);
  return issuesOf({ ...valid, ...change }).map((issue) => issue.split(": ")[0] ?? "");
}

describe("parseAutomations refuses", () => {
  it.each<[string, object, string[]]>([
    ["another schema", { schema: 2 }, ["schema"]],
    ["an unknown key", { pause: true }, ["pause"]],
    [
      "an unknown automation",
      { automations: { deploy: { enabled: true } } },
      ["automations.deploy"],
    ],
    [
      "an unknown setting",
      { automations: { maps: { enabled: true, on: 1 } } },
      ["automations.maps.on"],
    ],
    [
      "a switch that is no boolean",
      { automations: { maps: { enabled: "yes" } } },
      ["automations.maps.enabled"],
    ],
    ["a shell line as command", { agent: { ...AGENT, command: "claude -p" } }, ["agent.command"]],
    [
      "a shell line as the one argument",
      { agent: { ...AGENT, command: ["claude -p"] } },
      ["agent.command"],
    ],
    ["an empty command", { agent: { ...AGENT, command: [] } }, ["agent.command"]],
    ["no time limit", { agent: { command: ["claude"] } }, ["agent.timeoutMinutes"]],
    [
      "a time limit no job reaches",
      { agent: { ...AGENT, timeoutMinutes: 361 } },
      ["agent.timeoutMinutes"],
    ],
    [
      "a raised run",
      { automations: { maps: { enabled: true, budget: { perRunTokens: 2001 } } } },
      ["automations.maps.budget.perRunTokens"],
    ],
    [
      "a raised day",
      { automations: { maps: { enabled: true, budget: { perDayTokens: 6001 } } } },
      ["automations.maps.budget.perDayTokens"],
    ],
    ["a day no run fits into", { budget: { perRunTokens: 7000, perDayTokens: 6000 } }, ["budget"]],
    [
      "an own day no run fits into",
      { automations: { maps: { enabled: true, budget: { perDayTokens: 1999 } } } },
      ["automations.maps.budget"],
    ],
    [
      "a budget of nothing",
      { budget: { perRunTokens: 0, perDayTokens: 6000 } },
      ["budget.perRunTokens"],
    ],
  ])("%s, at its key", (_name, change, keys) => {
    expect(refusedKeys(change)).toEqual(keys);
  });

  it.each(AGENT_AUTOMATIONS)("%s without an agent and a budget once it is on", (name) => {
    const file = (enabled: boolean) => ({ schema: 1, automations: { [name]: { enabled } } });
    expect(issuesOf(file(true)).map((issue) => issue.split(": ")[0])).toEqual(["agent", "budget"]);
    expect(issuesOf(file(false))).toEqual([]);
  });

  it("an own budget without a common one it could lower", () => {
    const automations = { merge: { enabled: true, budget: { perRunTokens: 1 } } };
    expect(issuesOf({ schema: 1, automations })).toEqual([
      "automations.merge.budget: needs the common budget, which it can only lower",
    ]);
  });

  it.each([
    "GITHUB_TOKEN",
    "gh_token",
    "ACTIONS_ID_TOKEN_REQUEST_TOKEN",
    "SENTRY_AUTH_TOKEN",
    "SLACK_BOT_TOKEN",
    "LINEAR_API_KEY",
    "GIT_DIR",
    "ALETHA_HOME",
    "A=B",
  ])("%s as a variable for the agent", (name) => {
    expect(refusedKeys({ agent: { ...AGENT, env: ["ANTHROPIC_API_KEY", name] } })).toEqual([
      "agent.env.1",
    ]);
  });
});

describe("automation state", () => {
  const file = {
    schema: 1,
    agent: AGENT,
    budget: BUDGET,
    automations: {
      merge: { enabled: true },
      maps: { enabled: true, budget: { perRunTokens: 500 } },
      fuzz: { enabled: false },
    },
  };

  it("is off for every automation without a file", () => {
    const states = AUTOMATION_NAMES.map((name) => automation(null, name).state);
    expect(new Set(states)).toEqual(new Set(["off"]));
  });

  it("is on with the lowered budget only where the file switches it on", () => {
    const config = parseAutomations(file);
    expect(automation(config, "maps")).toEqual({
      state: "on",
      agent: AGENT,
      budget: { perRunTokens: 500, perDayTokens: 6000 },
    });
    expect(automation(config, "merge").state).toBe("on");
    expect(automation(config, "fuzz")).toEqual({ state: "off" });
    expect(automation(config, "revert")).toEqual({ state: "off" });
  });

  it("is paused for all that are on, by one switch, without any settings", () => {
    const config = parseAutomations({ ...file, paused: true });
    expect(automation(config, "maps")).toEqual({ state: "paused" });
    expect(automation(config, "merge")).toEqual({ state: "paused" });
    expect(automation(config, "fuzz")).toEqual({ state: "off" });
  });

  it("is no state at all for an invalid file", () => {
    expect(() => parseAutomations({ ...file, paused: "no" })).toThrow(AutomationsError);
    expect(() => parseAutomations(null)).toThrow(AutomationsError);
  });
});
