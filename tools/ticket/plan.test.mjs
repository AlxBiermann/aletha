import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { humanMergeFiles } from "../gate/checks/protected-paths.mjs";
import { loadPolicy } from "../lib/policy.mjs";
import { bypassActors, expectedRulesetFromText } from "../lib/ruleset.mjs";
import { appActor } from "./actor.mjs";
import { readLiveRuleset, ticketAuthor, useActor } from "./github.mjs";
import {
  CANCEL_REASONS,
  autoMergeCancelLine,
  humanCancelReason,
  rulesetVerdict,
  shipPlan,
  shipProtectedHits,
  shipRunsGate,
} from "./plan.mjs";
import { MERGE_TODOS, ownerTodos } from "./summary.mjs";
import { checksState, watchVerdict } from "./wait.mjs";

const OWNER = "AlxBiermann";
const APP_SLUG = "aletha-ai-workflow-agent";
const APP = { kind: "app", login: `${APP_SLUG}[bot]` };

/** `shipPlan`'s `author` for ticket #742 by `author` (`gh` JSON), as `ship` builds it under the App. */
function authorOf(author, facts = APP, whoami = () => null) {
  return ticketAuthor({ n: 742, issue: { number: 742, author }, facts, codeOwner: OWNER, whoami });
}

/** A ticket the code owner wrote: no reason for a human on its own. */
const OWNED = authorOf({ is_bot: false, login: OWNER });

const OVERRIDE = { grantedBy: "AlxBiermann", grantedAt: "2026-11-17", reason: "Fixture." };

describe("ship plan", () => {
  const native = { enabled: true, mode: "native", override: OVERRIDE };
  const hit = { file: "tools/x.mjs", pattern: "tools/**" };
  const human = {
    path: "human",
    disarm: true,
    arm: false,
    wait: "required",
    status: "In review",
    author: null,
  };
  const fine = { problems: [], error: null };
  const settling = { author: OWNED, armed: false };
  const green = { ...settling, hits: [], autoMerge: native, protectedCheck: "success" };

  it("protected hits take the human path with a disarm step and list the files", () => {
    const plan = shipPlan({ ...settling, hits: [hit], autoMerge: native, protectedCheck: null });
    expect(plan).toEqual({ ...human, reason: "tools/x.mjs ← tools/**" });
  });

  it("no local hits but a failed protected-paths check take the human path", () => {
    for (const protectedCheck of ["failure", "cancelled", "timed_out"]) {
      const plan = shipPlan({ ...settling, hits: [], autoMerge: native, protectedCheck });
      expect(plan).toEqual({
        ...human,
        reason: `check protected-paths concluded ${protectedCheck} on the PR head`,
      });
    }
  });

  it("a refusal after arming disarms and sets the status back to In progress", () => {
    const inputs = { ...green, ruleset: fine, refused: true };
    expect(shipPlan({ ...inputs, armed: true })).toEqual({
      path: "refuse",
      disarm: true,
      arm: false,
      wait: null,
      status: "In progress",
      reason: null,
      author: null,
    });
    expect(shipPlan({ ...inputs, armed: false })).toMatchObject({
      disarm: false,
      status: "In progress",
    });
  });

  it("a refused merge call keeps In review (the PR stays open); other refusals move back", () => {
    const inputs = { ...green, ruleset: fine, refused: true, armed: true };
    expect(shipPlan({ ...inputs, mergeRefused: true })).toEqual({
      path: "refuse",
      disarm: true,
      arm: false,
      wait: null,
      status: "In review",
      reason: null,
      author: null,
    });
    expect(shipPlan({ ...inputs, mergeRefused: false })).toMatchObject({ status: "In progress" });
    expect(shipPlan(inputs)).toMatchObject({ status: "In progress" });
  });

  it("autoMerge.enabled=false takes the human path", () => {
    const autoMerge = { enabled: false, mode: "native" };
    expect(shipPlan({ ...green, autoMerge })).toEqual({
      ...human,
      reason: "autoMerge.enabled is false in .aletha/policy.json",
    });
  });

  it("no hits wait for the protected-paths check before reading the ruleset", () => {
    const plan = shipPlan({ ...green, protectedCheck: null });
    expect(plan).toEqual({
      path: "await-check",
      disarm: false,
      arm: false,
      wait: null,
      status: "In review",
      reason: null,
      author: null,
    });
  });

  it("a green protected-paths check reads the ruleset before anything is armed", () => {
    expect(shipPlan(green)).toEqual({
      path: "read-ruleset",
      disarm: false,
      arm: false,
      wait: null,
      status: "In review",
      reason: null,
      author: null,
    });
    expect(shipPlan({ ...green, armed: true })).toMatchObject({
      path: "read-ruleset",
      disarm: true,
    });
  });

  it("the human path for any other reason never reads the ruleset", () => {
    for (const inputs of [
      { hits: [hit], autoMerge: native, protectedCheck: null },
      { hits: [hit], autoMerge: native, protectedCheck: "success" },
      { hits: [], autoMerge: native, protectedCheck: "failure" },
      { hits: [], autoMerge: { enabled: false, mode: "native" }, protectedCheck: "success" },
    ]) {
      expect(shipPlan({ ...settling, ...inputs })).toMatchObject({ path: "human" });
    }
  });

  it("a ruleset that differs from the expected one takes the human path, unarmed", () => {
    const problems = ['required_status_checks.required_status_checks: "gate" missing', "x: y"];
    const plan = shipPlan({ ...green, armed: true, ruleset: { problems, error: null } });
    expect(plan).toEqual({
      ...human,
      wait: "all",
      reason:
        'ruleset on main differs from .github/ruleset-main.json: required_status_checks.required_status_checks: "gate" missing; x: y',
    });
  });

  it("a ruleset that cannot be read takes the human path, unarmed", () => {
    const ruleset = { problems: [], error: "HTTP 403: Resource not accessible by integration" };
    expect(shipPlan({ ...green, ruleset })).toEqual({
      ...human,
      wait: "all",
      reason:
        "ruleset on main could not be checked: HTTP 403: Resource not accessible by integration",
    });
  });

  it("the expected ruleset arms auto-merge and waits for all checks", () => {
    expect(shipPlan({ ...green, ruleset: fine })).toEqual({
      path: "merge",
      disarm: false,
      arm: true,
      wait: "all",
      status: "In review",
      reason: null,
      author: null,
    });
    const poll = { enabled: true, mode: "poll", override: OVERRIDE };
    expect(shipPlan({ ...green, autoMerge: poll, ruleset: fine })).toMatchObject({
      path: "merge",
      arm: false,
      wait: "all",
    });
  });

  it("auto-merge without an owner's override goes to a human: no level is evaluated here", () => {
    const autoMerge = { enabled: true, mode: "native" };
    expect(shipPlan({ ...green, autoMerge, ruleset: fine })).toMatchObject({
      path: "human",
      arm: false,
      reason: "autoMerge has no override in .aletha/policy.json, and ship evaluates no level",
    });
  });

  it("the expected ruleset arms auto-merge for a ticket the code owner or the App wrote", () => {
    for (const author of [
      authorOf({ is_bot: false, login: "alxbiermann" }),
      authorOf({ is_bot: true, login: `app/${APP_SLUG}` }),
      authorOf({ is_bot: false, login: "agent-login" }, { kind: "shared" }, () => "agent-login"),
    ]) {
      const plan = shipPlan({ ...green, author, ruleset: fine });
      expect(plan).toMatchObject({ path: "merge", arm: true, reason: null });
    }
  });

  it("the owner's to-do names his command once the PR has a number, on the path he can take", () => {
    const target = { pr: 600, repo: "o/r" };
    const plan = shipPlan({ ...green, hits: [hit], author: OWNED });
    const first = (input) =>
      ownerTodos({ plan, hits: [hit], codeOwner: OWNER, afterMerge: [], ...input })[0];
    expect(first({ opener: APP.login, target })).toBe(
      `${MERGE_TODOS.approve} Or in a terminal, once the branch is up to date and the checks are green: \`gh pr review 600 -R o/r --approve && gh pr merge 600 -R o/r --squash\`.`,
    );
    expect(first({ opener: OWNER, target })).toBe(
      `${MERGE_TODOS.bypass} Or in a terminal: \`gh pr merge 600 -R o/r --squash --admin\`.`,
    );
    expect(first({ opener: APP.login })).toBe(MERGE_TODOS.approve);
    const auto = shipPlan({ ...green, author: OWNED, ruleset: fine });
    expect(first({ plan: auto, hits: [], opener: APP.login, target })).toBe(MERGE_TODOS.auto);
  });

  describe("ticket author", () => {
    const stranger = authorOf({ is_bot: false, login: "stranger" });
    const reason = "#742 was written by @stranger, not by the code owner: a human merges";
    const todos = (plan, hits) =>
      ownerTodos({ plan, hits, opener: null, codeOwner: OWNER, afterMerge: [] });

    it("a stranger's ticket inside agentPaths takes the human path naming the author", () => {
      const repo = loadPolicy();
      const hits = shipProtectedHits(["packages/core/src/index.ts"], repo, repo);
      expect(hits).toEqual([]);
      const plan = shipPlan({ ...green, hits, author: stranger });
      expect(plan).toEqual({ ...human, reason, author: reason });
      expect(todos(plan, hits)[0]).toBe(
        `Merge by hand ("Squash and merge" once the checks are green): ${reason}.`,
      );
      expect(humanCancelReason(hits, plan)).toBe(reason);
    });

    it("a stranger's ticket goes to a human before the check or the ruleset is read", () => {
      const plan = shipPlan({ ...green, protectedCheck: null, author: stranger });
      expect(plan).toEqual({ ...human, reason, author: reason });
    });

    it("names the author first, then the protected hits, in the reason and the to-dos", () => {
      const plan = shipPlan({ ...green, hits: [hit], author: stranger });
      expect(plan.reason).toBe(`${reason}\ntools/x.mjs ← tools/**`);
      expect(todos(plan, [hit]).slice(2)).toEqual([
        `${reason}.`,
        "1 file needs a human: `tools/x.mjs` ← `tools/**`.",
      ]);
      const owned = shipPlan({ ...green, hits: [hit], author: OWNED });
      expect(todos(owned, [hit]).slice(2)).toEqual([
        "1 file needs a human: `tools/x.mjs` ← `tools/**`.",
      ]);
    });

    it("another bot, the App's login without is_bot, a stranger as ambient login, and no author are not trusted", () => {
      const cases = [
        [authorOf({ is_bot: true, login: "app/dependabot" }), "@dependabot[bot]"],
        [authorOf({ is_bot: false, login: `app/${APP_SLUG}` }), `@app/${APP_SLUG}`],
        [authorOf({ login: "eve" }, { kind: "shared" }, () => "agent-login"), "@eve"],
        [authorOf(null), "an unknown author"],
      ];
      for (const [author, who] of cases) {
        const plan = shipPlan({ ...green, author, ruleset: fine });
        expect(plan.reason).toBe(
          `#742 was written by ${who}, not by the code owner: a human merges`,
        );
      }
    });

    it("a settling plan without the ticket author throws; a refusal needs none", () => {
      const inputs = { hits: [], autoMerge: native, protectedCheck: "success", armed: false };
      expect(() => shipPlan(inputs)).toThrow("the ticket's author is required");
      expect(() => shipPlan({ ...inputs, author: null })).toThrow(
        "the ticket's author is required",
      );
      expect(shipPlan({ ...inputs, refused: true })).toMatchObject({ path: "refuse" });
    });
  });

  it("the human path waits for the required checks before awaiting a human merge", () => {
    for (const inputs of [
      { hits: [hit], autoMerge: native, protectedCheck: null },
      { hits: [], autoMerge: native, protectedCheck: "failure" },
      { hits: [], autoMerge: { enabled: false, mode: "native" }, protectedCheck: "success" },
    ]) {
      expect(shipPlan({ ...settling, ...inputs })).toMatchObject({
        path: "human",
        wait: "required",
      });
    }
  });

  it("a ruleset in doubt waits for all checks: a missing ruleset may require none", () => {
    for (const ruleset of [
      { problems: ["required_status_checks: missing"], error: null },
      { problems: [], error: "HTTP 404: Not Found" },
    ]) {
      expect(shipPlan({ ...green, ruleset })).toMatchObject({ path: "human", wait: "all" });
    }
  });

  it("checks that ended cancelled are not green; a superseding run gets a grace period", () => {
    expect(checksState(["pass", "skipping"])).toBe("pass");
    expect(checksState(["pass", "cancel"])).toBe("cancel");
    expect(checksState(["cancel", "fail"])).toBe("fail");
    expect(checksState(["pass", "pending"])).toBe("pending");
    expect(checksState([])).toBe("pending");
    expect(checksState(["neutral"])).toBe("fail");
    expect(watchVerdict("pass", { sinceStart: 0, sinceCancel: 0 })).toBe("green");
    expect(watchVerdict("cancel", { sinceStart: 0, sinceCancel: 30_000 })).toBe("wait");
    expect(watchVerdict("cancel", { sinceStart: 0, sinceCancel: 120_000 })).toBe("red");
    expect(watchVerdict("pending", { sinceStart: 60_000, sinceCancel: 0 })).toBe("wait");
    expect(watchVerdict("pending", { sinceStart: 15 * 60_000, sinceCancel: 0 })).toBe("red");
    expect(watchVerdict("fail", { sinceStart: 0, sinceCancel: 0 })).toBe("red");
  });

  describe("gate before push", () => {
    const root = "/repo";
    const active = { root, hooksPath: ".githooks", hookExecutable: true, publishes: true };

    it("an active pre-push hook on a publishing push has no explicit gate step", () => {
      expect(shipRunsGate(active)).toBe(false);
      expect(shipRunsGate({ ...active, hooksPath: "/repo/.githooks/" })).toBe(false);
    });

    it("without the hook, or when the push publishes nothing, ship runs the gate", () => {
      expect(shipRunsGate({ ...active, hooksPath: "" })).toBe(true);
      expect(shipRunsGate({ ...active, hooksPath: ".git/hooks" })).toBe(true);
      expect(shipRunsGate({ ...active, hooksPath: "/elsewhere/.githooks" })).toBe(true);
      expect(shipRunsGate({ ...active, hookExecutable: false })).toBe(true);
      expect(shipRunsGate({ ...active, publishes: false })).toBe(true);
    });
  });
});

describe("cancelled auto-merge line", () => {
  const owner = { login: "AlxBiermann", is_bot: false };
  const cancelled = { state: "cancelled", enabledBy: owner };
  const line = (reason, extra = {}) =>
    autoMergeCancelLine({
      command: "ship",
      pr: 225,
      outcome: cancelled,
      reason,
      codeOwner: "AlxBiermann",
      ...extra,
    });
  const again = "@AlxBiermann enables it again after approving the new head";

  it("protected hits: the human path names the code owner and his next step", () => {
    const plan = { reason: "ignored", author: null };
    const reason = humanCancelReason([{ file: "tools/x.mjs", pattern: "tools/**" }], plan);
    expect(line(reason)).toBe(
      `ship: cancelled auto-merge on PR #225, enabled by the code owner @AlxBiermann: it changes protected paths, so a human merges; ${again}`,
    );
  });

  it("a human path without hits gives the first line of the plan's reason, nothing after it", () => {
    const plan = { reason: "ruleset main differs\n  rules.x: missing", author: null };
    const reason = humanCancelReason([], plan);
    expect(line(reason)).toBe(
      `ship: cancelled auto-merge on PR #225, enabled by the code owner @AlxBiermann: a human merges: ruleset main differs; ${again}`,
    );
  });

  it("the re-ship, the refusal and start each give their own reason", () => {
    expect(line(CANCEL_REASONS.reship)).toBe(
      `ship: cancelled auto-merge on PR #225, enabled by the code owner @AlxBiermann: every ship cancels it before re-checking the change, and arms it again only on a PR that may merge automatically; ${again}`,
    );
    expect(line(CANCEL_REASONS.refused)).toBe(
      `ship: cancelled auto-merge on PR #225, enabled by the code owner @AlxBiermann: ship stopped; nothing merges until the next ship; ${again}`,
    );
    expect(line(CANCEL_REASONS.start, { command: "start" })).toBe(
      `start: cancelled auto-merge on PR #225, enabled by the code owner @AlxBiermann: work resumes on it; ${again}`,
    );
  });

  it("names the App, another login or an unknown one by what they are", () => {
    const app = {
      state: "cancelled",
      enabledBy: { login: "app/trellis-ai-workflow-agent", is_bot: true },
    };
    expect(line(CANCEL_REASONS.refused, { outcome: app })).toBe(
      "ship: cancelled auto-merge on PR #225, enabled by the App app/trellis-ai-workflow-agent: ship stopped; nothing merges until the next ship; ship arms it again once the PR may merge by itself",
    );
    const other = { state: "cancelled", enabledBy: { login: "octo", is_bot: false } };
    expect(line("work resumes on it", { outcome: other })).toBe(
      "ship: cancelled auto-merge on PR #225, enabled by @octo: work resumes on it; @octo enables it again after approving the new head",
    );
    const unknown = { state: "cancelled", enabledBy: null };
    expect(line("work resumes on it", { outcome: unknown })).toBe(
      "ship: cancelled auto-merge on PR #225, enabled by an unknown login: work resumes on it; enable it again after approving the new head",
    );
  });

  it("nothing pending: no line; a request that could not be read: said so", () => {
    expect(line(CANCEL_REASONS.reship, { outcome: { state: "none" } })).toBeNull();
    const outcome = { state: "unknown", error: "could not read it" };
    expect(line(CANCEL_REASONS.start, { command: "start", outcome })).toBe(
      `start: could not tell whether auto-merge was armed on PR #225: could not read it; cancelled it in case it was: work resumes on it; if it was, ${again}`,
    );
    const multiline = { state: "unknown", error: "gh pr view printed no JSON:\n<html>" };
    expect(line(CANCEL_REASONS.reship, { outcome: multiline })).toMatch(
      /^ship: could not tell whether auto-merge was armed on PR #225: gh pr view printed no JSON:; cancelled it in case it was: [^\n]*$/,
    );
  });
});

const RULESET = expectedRulesetFromText(
  readFileSync(join(import.meta.dirname, "..", "..", ".github", "ruleset-main.json"), "utf8"),
);
const APP_NOTE =
  "bypass actors not visible to the App token; checked by the owner with node tools/setup/github.mjs";

/** Live rules holding exactly the expected file's rules, `override` merged into their parameters. */
function liveRules(override = {}) {
  return Object.entries(RULESET.rules).map(([type, parameters]) => ({
    type,
    parameters: { ...parameters, ...override[type] },
    ruleset_id: 1,
  }));
}

describe("ruleset by identity", () => {
  const expected = RULESET;
  const NOTE = APP_NOTE;
  const green = {
    author: OWNED,
    hits: [],
    autoMerge: { enabled: true, mode: "native", override: OVERRIDE },
    protectedCheck: "success",
    armed: false,
  };
  const integration = { actor_type: "Integration", actor_id: 5830059, bypass_mode: "always" };

  /**
   * A reader as `rulesetVerdict` calls it, recording what it was asked. A request for bypass
   * actors gets ruleset 1 as GitHub answers it: with `actors`, or, for the App (`actors` null),
   * without `bypass_actors`, which `bypassActors` refuses.
   */
  function reader(rules, actors) {
    const calls = [];
    const read = (options) => {
      calls.push(options);
      if (!options.bypassActors) return { rules, bypassActors: null };
      const ruleset = actors === null ? { id: 1 } : { id: 1, bypass_actors: actors };
      return { rules, bypassActors: bypassActors([ruleset]) };
    };
    return { read, calls };
  }

  it("under app compares the rules, never asks for bypass actors, and names the owner's check", () => {
    const { read, calls } = reader(liveRules(), null);
    const verdict = rulesetVerdict({ kind: "app", expected, read });
    expect(calls).toEqual([{ bypassActors: false }]);
    expect(verdict).toEqual({ problems: [], error: null, note: NOTE });
    expect(shipPlan({ ...green, ruleset: verdict })).toMatchObject({ path: "merge", arm: true });
  });

  it("under app a weakened pull_request parameter still takes the human path", () => {
    const weakened = { pull_request: { required_approving_review_count: 0 } };
    const { read } = reader(liveRules(weakened), null);
    const verdict = rulesetVerdict({ kind: "app", expected, read });
    expect(verdict.problems).toEqual([
      "pull_request.required_approving_review_count: expected 1, got 0",
    ]);
    expect(shipPlan({ ...green, ruleset: verdict })).toMatchObject({
      path: "human",
      arm: false,
      reason:
        "ruleset on main differs from .github/ruleset-main.json: pull_request.required_approving_review_count: expected 1, got 0",
    });
  });

  it("under shared the expected admin entry passes and the plan arms", () => {
    const { read, calls } = reader(liveRules(), expected.bypass_actors);
    const verdict = rulesetVerdict({ kind: "shared", expected, read });
    expect(calls).toEqual([{ bypassActors: true }]);
    expect(verdict).toEqual({ problems: [], error: null, note: null });
    expect(shipPlan({ ...green, ruleset: verdict })).toMatchObject({ path: "merge", arm: true });
  });

  it("under shared an extra Integration bypass actor takes the human path", () => {
    const { read } = reader(liveRules(), [...expected.bypass_actors, integration]);
    const verdict = rulesetVerdict({ kind: "shared", expected, read });
    const problem =
      'bypass_actors: {"actor_id":5830059,"actor_type":"Integration","bypass_mode":"always"} not expected';
    expect(verdict.problems).toEqual([problem]);
    expect(shipPlan({ ...green, ruleset: verdict })).toMatchObject({
      path: "human",
      arm: false,
      reason: `ruleset on main differs from .github/ruleset-main.json: ${problem}`,
    });
  });
});

describe("ruleset read as the App", () => {
  afterEach(() => {
    useActor(() => null);
    vi.unstubAllEnvs();
  });

  /**
   * A stub `gh` first on PATH that logs each call's arguments and token and answers as GitHub
   * answers the App: the live rules, and ruleset 1 without `bypass_actors`. Then acts as a stub
   * App (its token minted by `tokens`, no config).
   */
  function actAsAppAgainstStub() {
    const bin = mkdtempSync(join(tmpdir(), "aletha-ruleset-"));
    writeFileSync(join(bin, "rules.json"), JSON.stringify(liveRules()));
    const script = [
      "#!/usr/bin/env node",
      'const { appendFileSync, readFileSync } = require("node:fs");',
      'const { join } = require("node:path");',
      "const args = process.argv.slice(2);",
      "const log = { args, GH_TOKEN: process.env.GH_TOKEN ?? null };",
      'appendFileSync(join(__dirname, "calls.jsonl"), JSON.stringify(log) + "\\n");',
      'if (/\\/rules\\/branches\\//.test(args[1])) process.stdout.write(readFileSync(join(__dirname, "rules.json"), "utf8"));',
      'else if (/\\/rulesets\\/\\d+$/.test(args[1])) process.stdout.write(JSON.stringify({ id: 1, name: "main" }));',
      "else process.exit(1);",
    ].join("\n");
    writeFileSync(join(bin, "gh"), script);
    chmodSync(join(bin, "gh"), 0o755);
    vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
    const token = "app-installation-token-for-tests";
    const tokens = () => ({
      token,
      slug: "probe-app",
      appId: 42,
      expiresAt: Date.now() + 3_600_000,
    });
    useActor(() => appActor({ configPath: "/cfg/app.json", tokens, env: { ...process.env } }));
    const calls = () =>
      readFileSync(join(bin, "calls.jsonl"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
    return { bin, token, calls };
  }

  it("reads only the rules with the App token and never fetches a ruleset", () => {
    const { bin, token, calls } = actAsAppAgainstStub();
    try {
      const read = (options) => readLiveRuleset("o/r", "main", options);
      const verdict = rulesetVerdict({ kind: "app", expected: RULESET, read });
      expect(verdict).toEqual({ problems: [], error: null, note: APP_NOTE });
      expect(calls()).toEqual([
        { args: ["api", "repos/o/r/rules/branches/main?per_page=100"], GH_TOKEN: token },
      ]);
      // Asked for them, GitHub's answer to the App holds no bypass actors, which never passes.
      expect(() => readLiveRuleset("o/r", "main", { bypassActors: true })).toThrow(
        "ruleset 1 shows no bypass_actors; only a token with write access to the ruleset sees them",
      );
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe("shipProtectedHits: base policy and head policy", () => {
  const base = { protectedPaths: [".github/**", "tools/**", ".aletha/policy.json"] };

  it("a head policy without tools/** still hits tools/x.mjs when the base policy lists it", () => {
    const head = { protectedPaths: [".github/**", ".aletha/policy.json"] };
    const files = ["tools/x.mjs", ".aletha/policy.json", "README.md"];
    expect(shipProtectedHits(files, base, head)).toEqual([
      { file: "tools/x.mjs", pattern: "tools/**" },
      { file: ".aletha/policy.json", pattern: ".aletha/policy.json" },
    ]);
  });

  it("an empty head protectedPaths yields the same hits as the base policy alone", () => {
    const files = ["tools/x.mjs", ".github/workflows/x.yml", "packages/core/src/a.ts"];
    expect(shipProtectedHits(files, base, { protectedPaths: [] })).toEqual(
      shipProtectedHits(files, base, base),
    );
    expect(shipProtectedHits(files, base, { protectedPaths: [] })).toHaveLength(2);
  });

  it("patterns added by the head policy count too", () => {
    const head = { protectedPaths: ["docs/**"] };
    expect(shipProtectedHits(["docs/a.md"], base, head)).toEqual([
      { file: "docs/a.md", pattern: "docs/**" },
    ]);
  });

  describe("with agentPaths", () => {
    const OUTSIDE = "(outside agentPaths)";
    const owned = { ...base, codeOwner: "o", agentPaths: ["packages/**", "README.md"] };

    it("neither policy with agentPaths gives the protected hits only", () => {
      const files = ["tools/x.mjs", ".gitignore", "packages/a.ts"];
      expect(shipProtectedHits(files, base, base)).toEqual([
        { file: "tools/x.mjs", pattern: "tools/**" },
      ]);
    });

    it("a base without agentPaths and a head with them uses the head's allowlist", () => {
      const files = ["packages/a.ts", ".gitignore", "Packages/b.ts", "tools/x.mjs"];
      expect(shipProtectedHits(files, base, owned)).toEqual([
        { file: ".gitignore", pattern: OUTSIDE },
        { file: "Packages/b.ts", pattern: OUTSIDE },
        { file: "tools/x.mjs", pattern: "tools/**" },
      ]);
    });

    it("a head cannot widen the base's allowlist for its own files", () => {
      const head = { ...owned, agentPaths: [...owned.agentPaths, "docs/**", ".gitignore"] };
      expect(shipProtectedHits(["docs/a.md", ".gitignore", "README.md"], owned, head)).toEqual([
        { file: "docs/a.md", pattern: OUTSIDE },
        { file: ".gitignore", pattern: OUTSIDE },
      ]);
    });

    it("a head that drops codeOwner and agentPaths is still judged by the base's allowlist", () => {
      expect(shipProtectedHits([".gitignore", "packages/a.ts"], owned, base)).toEqual([
        { file: ".gitignore", pattern: OUTSIDE },
      ]);
    });

    it("a head can narrow the allowlist", () => {
      const head = { ...owned, agentPaths: ["packages/**"] };
      expect(shipProtectedHits(["README.md", "packages/a.ts"], owned, head)).toEqual([
        { file: "README.md", pattern: OUTSIDE },
      ]);
    });

    it("a protected pattern wins over (outside agentPaths), also inside the allowlist", () => {
      const head = { ...owned, protectedPaths: [...owned.protectedPaths, "**/tsconfig*.json"] };
      const files = ["tools/x.mjs", "packages/core/tsconfig.json"];
      expect(shipProtectedHits(files, owned, head)).toEqual([
        { file: "tools/x.mjs", pattern: "tools/**" },
        { file: "packages/core/tsconfig.json", pattern: "**/tsconfig*.json" },
      ]);
    });

    it("on the repo policy as base and head, equals Stage 0's humanMergeFiles", () => {
      const repo = loadPolicy();
      const files = ["packages/a.ts", ".gitignore", "docs/prd.md", "Packages/a.ts", "README.md"];
      expect(shipProtectedHits(files, repo, repo)).toEqual(humanMergeFiles(files, repo));
      expect(shipProtectedHits(files, repo, repo)).toHaveLength(3);
    });
  });
});
