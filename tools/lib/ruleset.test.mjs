import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  EXPECTED_RULESET_FILE,
  bypassActors,
  expectedRulesetFromText,
  parseExpectedRuleset,
  rulesetIds,
  rulesetProblems,
} from "./ruleset.mjs";
import { ROOT } from "./sh.mjs";

// The real artifacts: the expected file, the rules/branches/main response captured on 2026-11-19
// (tools/fixtures/ruleset-live-main.json, before #129's apply) and the same response with #129's
// `pull_request` parameters (tools/fixtures/ruleset-live-main-codeowners.json, the applied state).
const expected = expectedRulesetFromText(readFileSync(join(ROOT, EXPECTED_RULESET_FILE), "utf8"));
const fixture = (name) => JSON.parse(readFileSync(join(ROOT, "tools", "fixtures", name), "utf8"));
const beforeApply = fixture("ruleset-live-main.json");
const captured = fixture("ruleset-live-main-codeowners.json");
/** The bypass entry of the solo preset (#129, owner decision D4). */
const ADMIN_ROLE = { actor_type: "RepositoryRole", actor_id: 5, bypass_mode: "pull_request" };

/** A fresh copy of the captured rules; `edit(rules)` changes it in place. */
function liveRules(edit = () => {}) {
  const rules = structuredClone(captured);
  edit(rules);
  return rules;
}

function rule(rules, type) {
  return rules.find((item) => item.type === type);
}

function problems(rules, bypass = null) {
  return rulesetProblems(expected, { rules, bypassActors: bypass });
}

const CHECKS = "required_status_checks.required_status_checks";

describe("expected ruleset file", () => {
  it("names the three required checks of the GitHub Actions app, strict, and the admin bypass", () => {
    expect(expected.branch).toBe("main");
    expect(expected.bypass_actors).toEqual([ADMIN_ROLE]);
    expect(Object.keys(expected.rules).sort()).toEqual([
      "deletion",
      "non_fast_forward",
      "pull_request",
      "required_linear_history",
      "required_status_checks",
    ]);
    const checks = expected.rules.required_status_checks;
    expect(checks.strict_required_status_checks_policy).toBe(true);
    expect(checks.required_status_checks).toEqual([
      { context: "gate", integration_id: 15368 },
      { context: "gate-exec", integration_id: 15368 },
      { context: "workflow-lint", integration_id: 15368 },
    ]);
  });

  it("rejects a file without rules, naming the key", () => {
    const rest = { ...expected };
    delete rest.rules;
    expect(() => parseExpectedRuleset(rest)).toThrow(`${EXPECTED_RULESET_FILE}: "rules"`);
  });

  it("rejects other shapes, naming the key path", () => {
    const cases = [
      [[], '"(root)" must be an object'],
      [{ ...expected, schema: 2 }, '"schema" must be 1'],
      [{ ...expected, branch: "" }, '"branch" must be "main", got ""'],
      [{ ...expected, branch: "release" }, '"branch" must be "main", got "release"'],
      [{ ...expected, bypass_actors: null }, '"bypass_actors"'],
      [{ ...expected, rules: {} }, '"rules" must be a non-empty object keyed by rule type'],
      [{ ...expected, rules: { deletion: true } }, '"rules.deletion"'],
      [
        { ...expected, rules: { required_status_checks: { required_status_checks: [] } } },
        '"rules.required_status_checks.required_status_checks" must be a non-empty array',
      ],
      [
        { ...expected, rules: { required_status_checks: {} } },
        '"rules.required_status_checks.required_status_checks" must be a non-empty array',
      ],
      [
        { ...expected, rules: { required_status_checks: { required_status_checks: [{}] } } },
        '"rules.required_status_checks.required_status_checks[0]" needs a context',
      ],
      [
        {
          ...expected,
          rules: { required_status_checks: { required_status_checks: [{ context: "gate" }] } },
        },
        "needs an integer integration_id",
      ],
    ];
    for (const [json, message] of cases) {
      expect(() => parseExpectedRuleset(json)).toThrow(message);
    }
    expect(() => expectedRulesetFromText("{", "x.json")).toThrow("x.json is not JSON");
  });
});

describe("rulesetProblems", () => {
  it("the applied live rules hold the expected ruleset", () => {
    expect(problems(liveRules())).toEqual([]);
  });

  it("the rules captured before the apply are drift in the three pull_request parameters", () => {
    expect(problems(structuredClone(beforeApply))).toEqual([
      "pull_request.dismiss_stale_reviews_on_push: expected true, got false",
      "pull_request.require_code_owner_review: expected true, got false",
      "pull_request.required_approving_review_count: expected 1, got 0",
    ]);
  });

  it("order, extra rules and extra required checks are no drift", () => {
    const reordered = liveRules((rules) => {
      rules.reverse();
      rule(rules, "required_status_checks").parameters.required_status_checks.reverse();
      rule(rules, "pull_request").parameters.allowed_merge_methods = ["squash", "squash"];
    });
    expect(problems(reordered)).toEqual([]);
    const tighter = liveRules((rules) => {
      rules.push({ type: "required_signatures", ruleset_id: 1 });
      rule(rules, "required_status_checks").parameters.required_status_checks.push({
        context: "audit",
        integration_id: 15368,
      });
    });
    expect(problems(tighter)).toEqual([]);
  });

  it("names each missing rule", () => {
    for (const type of Object.keys(expected.rules)) {
      const rules = liveRules((all) => all.splice(all.indexOf(rule(all, type)), 1));
      expect(problems(rules)).toEqual([`${type}: missing`]);
    }
  });

  it("names each changed pull_request parameter", () => {
    const changed = {
      allowed_merge_methods: ["rebase"],
      dismiss_stale_reviews_on_push: false,
      require_code_owner_review: false,
      require_extra_approval_for_unattributed_changes: false,
      require_last_push_approval: true,
      required_approving_review_count: 0,
      required_review_thread_resolution: false,
      required_reviewers: [{ file_patterns: ["*"], minimum_approvals: 1, reviewer: {} }],
    };
    expect(Object.keys(changed).sort()).toEqual(Object.keys(expected.rules.pull_request).sort());
    for (const [key, value] of Object.entries(changed)) {
      const rules = liveRules((all) => (rule(all, "pull_request").parameters[key] = value));
      const [problem, ...rest] = problems(rules);
      expect(problem).toMatch(new RegExp(`^pull_request\\.${key}: expected .+, got `));
      expect(rest).toEqual([]);
    }
  });

  it("names a parameter the live rule no longer returns", () => {
    const rules = liveRules(
      (all) => delete rule(all, "pull_request").parameters.required_review_thread_resolution,
    );
    expect(problems(rules)).toEqual([
      "pull_request.required_review_thread_resolution: expected true, got none",
    ]);
  });

  it("allowed_merge_methods gaining merge is drift", () => {
    const rules = liveRules((all) =>
      rule(all, "pull_request").parameters.allowed_merge_methods.push("merge"),
    );
    expect(problems(rules)).toEqual([
      'pull_request.allowed_merge_methods: expected ["squash"], got ["squash","merge"]',
    ]);
  });

  it("names each missing required check", () => {
    for (const context of ["gate", "gate-exec", "workflow-lint"]) {
      const rules = liveRules((all) => {
        const params = rule(all, "required_status_checks").parameters;
        params.required_status_checks = params.required_status_checks.filter(
          (check) => check.context !== context,
        );
      });
      expect(problems(rules)).toEqual([`${CHECKS}: "${context}" missing`]);
    }
  });

  it("a required check bound to another app, or to none, is drift", () => {
    const changed = liveRules(
      (all) =>
        (rule(all, "required_status_checks").parameters.required_status_checks[1].integration_id =
          1),
    );
    expect(problems(changed)).toEqual([
      `${CHECKS}: "gate-exec" integration_id expected 15368, got 1`,
    ]);
    const unbound = liveRules(
      (all) =>
        delete rule(all, "required_status_checks").parameters.required_status_checks[0]
          .integration_id,
    );
    expect(problems(unbound)).toEqual([
      `${CHECKS}: "gate" integration_id expected 15368, got none`,
    ]);
  });

  it("a non-strict policy or checks skipped on create are drift", () => {
    const loose = liveRules(
      (all) =>
        (rule(all, "required_status_checks").parameters.strict_required_status_checks_policy =
          false),
    );
    expect(problems(loose)).toEqual([
      "required_status_checks.strict_required_status_checks_policy: expected true, got false",
    ]);
    const onCreate = liveRules(
      (all) => (rule(all, "required_status_checks").parameters.do_not_enforce_on_create = true),
    );
    expect(problems(onCreate)).toEqual([
      "required_status_checks.do_not_enforce_on_create: expected false, got true",
    ]);
  });

  it("one strict rule among several of a type is enough; otherwise the closest is named", () => {
    const weak = structuredClone(rule(captured, "pull_request"));
    weak.parameters.required_review_thread_resolution = false;
    expect(problems([...liveRules(), weak])).toEqual([]);
    const weaker = structuredClone(weak);
    weaker.parameters.require_code_owner_review = false;
    const rules = liveRules((all) => all.splice(all.indexOf(rule(all, "pull_request")), 1, weaker));
    expect(problems([...rules, weak])).toEqual([
      "pull_request.required_review_thread_resolution: expected true, got false",
    ]);
  });

  it("bypass actors: the expected admin entry passes, any other live actor is drift", () => {
    expect(problems(liveRules(), [ADMIN_ROLE])).toEqual([]);
    const app = { actor_id: 5830059, actor_type: "Integration", bypass_mode: "always" };
    expect(problems(liveRules(), [ADMIN_ROLE, app])).toEqual([
      'bypass_actors: {"actor_id":5830059,"actor_type":"Integration","bypass_mode":"always"} not expected',
    ]);
    const always = { ...ADMIN_ROLE, bypass_mode: "always" };
    expect(problems(liveRules(), [always])).toEqual([
      'bypass_actors: {"actor_id":5,"actor_type":"RepositoryRole","bypass_mode":"always"} not expected',
    ]);
  });

  it("bypass actors: an expected actor missing live only tightens", () => {
    expect(problems(liveRules(), [])).toEqual([]);
  });

  it("bypass actors: not compared when the caller cannot see them (null)", () => {
    expect(problems(liveRules(), null)).toEqual([]);
    expect(problems(liveRules())).toEqual([]);
  });

  it("an unexpected shape is a problem, never silence", () => {
    expect(problems({ message: "Not Found", status: "404" })).toEqual([
      "live rules: expected a JSON array of rules, got object",
    ]);
    expect(problems(null)).toEqual(["live rules: expected a JSON array of rules, got null"]);
    expect(problems([...liveRules(), { parameters: {} }, "deletion"])).toEqual([
      'live rules: entry 5 has no string "type"',
      'live rules: entry 6 has no string "type"',
    ]);
    const odd = liveRules((all) => (rule(all, "pull_request").parameters = "x"));
    expect(problems(odd)).toEqual(['pull_request: parameters expected an object, got "x"']);
    const listless = liveRules(
      (all) => (rule(all, "required_status_checks").parameters.required_status_checks = null),
    );
    expect(problems(listless)).toEqual([`${CHECKS}: expected a list of checks, got null`]);
  });
});

describe("ruleset ids and bypass actors", () => {
  it("lists each ruleset once and refuses a rule without its ruleset", () => {
    expect(rulesetIds(liveRules())).toEqual([27491537]);
    expect(rulesetIds({ message: "Not Found" })).toEqual([]);
    expect(() => rulesetIds([{ type: "deletion" }])).toThrow(
      "live rule 0 has no integer ruleset_id",
    );
  });

  it("collects bypass actors and throws when a ruleset hides them", () => {
    const actor = { actor_id: 1, actor_type: "OrganizationAdmin", bypass_mode: "always" };
    expect(
      bypassActors([
        { id: 1, bypass_actors: [] },
        { id: 2, bypass_actors: [actor] },
      ]),
    ).toEqual([actor]);
    expect(() => bypassActors([{ id: 27491537, name: "main" }])).toThrow(
      "ruleset 27491537 shows no bypass_actors",
    );
    expect(() => bypassActors([null])).toThrow("ruleset ? shows no bypass_actors");
  });
});
