import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHECK_START_LIMIT_MS,
  Refusal,
  blockTicket,
  checkStartDecision,
  criteriaHash,
  criteriaRequired,
  criteriaSection,
  criteriaVerdict,
  freezeCriteria,
  humanMergeHint,
  lintTicketBody,
  mergePrBody,
  mergeWaitDecision,
  newTicket,
  normaliseCriteria,
  parseBlockers,
  parsePorcelainZ,
  parseRelated,
  parseTicketFile,
  prNeedsEdit,
  prTitle,
  proofIds,
  protectedCheckConclusion,
  recordCriteriaChange,
  relatedStatusLines,
  renderIdentitySection,
  renderPrBody,
  resumeNotice,
  rulesetVerdict,
  shipPlan,
  shipProtectedHits,
  shipRunsGate,
  slug,
  startStatusDecision,
  trustedMainRed,
} from "./ticket.mjs";
import { humanMergeFiles } from "./gate/checks/protected-paths.mjs";
import { textHash } from "./lib/evidence-bundle.mjs";
import { loadPolicy } from "./lib/policy.mjs";
import { bypassActors, expectedRulesetFromText } from "./lib/ruleset.mjs";
import { appActor } from "./ticket/actor.mjs";
import { readLiveRuleset, useActor } from "./ticket/github.mjs";
import { CANCEL_REASONS, autoMergeCancelLine, humanCancelReason } from "./ticket/plan.mjs";
import { checksState, watchVerdict } from "./ticket/wait.mjs";

const SECTIONS = {
  Goal: "Add a README that points to the PRD.",
  "Proof criteria": [
    "- [ ] **P1** `README.md` names `AGENTS.md` and `docs/prd.md`",
    "- [x] **P2** `pnpm gate --only format` is green",
  ].join("\n"),
  Scope: "- `README.md`",
  PRD: "process",
  "Blocked by": "none",
  Playbook: "chore",
};

function body(overrides = {}) {
  return Object.entries({ ...SECTIONS, ...overrides })
    .filter(([, text]) => text !== null)
    .map(([name, text]) => `## ${name}\n\n${text}\n`)
    .join("\n");
}

describe("lintTicketBody", () => {
  it("accepts a complete ticket", () => {
    expect(lintTicketBody(body())).toEqual([]);
  });

  it("accepts blocker refs and ignores template comments", () => {
    const text = body({ "Blocked by": "<!-- issue numbers -->\n#12, #13" });
    expect(lintTicketBody(text)).toEqual([]);
  });

  for (const name of Object.keys(SECTIONS)) {
    it(`reports a missing "## ${name}" section`, () => {
      const errors = lintTicketBody(body({ [name]: null }));
      expect(errors).toContain(`missing section "## ${name}"`);
    });
  }

  it("reports a section that only holds a template comment as empty", () => {
    const errors = lintTicketBody(body({ Goal: "<!-- What should be true afterwards? -->" }));
    expect(errors).toContain('section "## Goal" is empty');
  });

  it("rejects a proof line without **P<n>**", () => {
    const errors = lintTicketBody(body({ "Proof criteria": "- [ ] README exists" }));
    expect(errors.some((e) => e.includes('line "- [ ] README exists" does not match'))).toBe(true);
    expect(errors.some((e) => e.includes("needs at least one line"))).toBe(true);
  });

  it("rejects a duplicate proof id", () => {
    const errors = lintTicketBody(body({ "Proof criteria": "- [ ] **P1** a\n- [ ] **P1** b" }));
    expect(errors).toContain("proof id P1 is used twice");
  });

  it("rejects an invalid playbook", () => {
    const errors = lintTicketBody(body({ Playbook: "refactor" }));
    expect(errors).toHaveLength(1);
    expect(errors).toContain('"## Playbook" must be one of feature, bugfix, chore; got "refactor"');
  });

  it("rejects blockers that are not issue refs", () => {
    const errors = lintTicketBody(body({ "Blocked by": "T1 and T2" }));
    expect(errors.some((e) => e.startsWith('"## Blocked by" must be "none"'))).toBe(true);
  });

  it("does not treat headings inside fenced code as sections", () => {
    const goal = "Example:\n\n```md\n## Playbook\n```";
    expect(lintTicketBody(body({ Goal: goal }))).toEqual([]);
  });
});

describe("ticket body parsing", () => {
  it("parses blockers and proof ids", () => {
    const text = body({ "Blocked by": "#4, #7" });
    expect(parseBlockers(text)).toEqual([4, 7]);
    expect(parseBlockers(body())).toEqual([]);
    expect(proofIds(text)).toEqual(["P1", "P2"]);
  });

  it("splits a ticket file into title and body", () => {
    const ticket = parseTicketFile("\n# Add README\n\n## Goal\n\nx\n");
    expect(ticket).toEqual({ title: "Add README", body: "## Goal\n\nx\n" });
    expect(parseTicketFile("Add README\n")).toBeNull();
  });
});

describe("Related section", () => {
  const valid = [
    "- #2 (pattern): the new module follows `packages/cli/src/policy/`",
    "- #36 (touches): adds the dependency rule for new modules",
    "- #12 (follow-up-of): split from there",
  ].join("\n");

  it("a body without the section is valid", () => {
    expect(lintTicketBody(body())).toEqual([]);
    expect(parseRelated(body())).toEqual([]);
  });

  it("a valid section is accepted", () => {
    const text = body({ Related: valid });
    expect(lintTicketBody(text)).toEqual([]);
    expect(parseRelated(text)).toEqual([
      { number: 2, kind: "pattern", why: "the new module follows `packages/cli/src/policy/`" },
      { number: 36, kind: "touches", why: "adds the dependency rule for new modules" },
      { number: 12, kind: "follow-up-of", why: "split from there" },
    ]);
  });

  for (const [name, line] of [
    ["rejects a line without a kind", "- #2: the walking skeleton is the pattern to follow"],
    ["rejects a line with an unknown kind", "- #2 (see-also): the walking skeleton"],
    ["rejects a line without a reason", "- #2 (pattern):"],
  ]) {
    it(name, () => {
      const errors = lintTicketBody(body({ Related: `${valid}\n${line}` }));
      expect(errors).toHaveLength(1);
      expect(errors[0]).toContain(`"${line}"`);
      expect(errors[0]).toContain("pattern, touches, follow-up-of");
    });
  }

  it("rejects an empty section", () => {
    const errors = lintTicketBody(body({ Related: "<!-- kinds: pattern, touches -->" }));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('"## Related" needs at least one line');
  });
});

describe("related status", () => {
  const open = {
    number: 36,
    kind: "touches",
    why: "same area",
    title: "Enforce cli module entries",
    state: "OPEN",
    status: "Ready",
    mergedPrUrl: null,
  };

  it("an open reference", () => {
    expect(relatedStatusLines([open])).toEqual([
      "Related:",
      "  #36 (touches) Enforce cli module entries: open, Ready",
    ]);
    expect(relatedStatusLines([])).toEqual([]);
  });

  it("a merged reference with its PR URL", () => {
    const merged = {
      number: 2,
      kind: "pattern",
      why: "module layout",
      title: "Walking skeleton",
      state: "CLOSED",
      status: "Done",
      mergedPrUrl: "https://github.com/AlxBiermann/trellis/pull/35",
    };
    expect(relatedStatusLines([merged])).toEqual([
      "Related:",
      "  #2 (pattern) Walking skeleton: closed, Done, merged in https://github.com/AlxBiermann/trellis/pull/35",
    ]);
  });

  it("warns for a touches reference that is In review", () => {
    const lines = relatedStatusLines([
      { ...open, status: "In review" },
      { ...open, number: 40, kind: "pattern", status: "In review" },
    ]);
    const warnings = lines.filter((line) => line.startsWith("warning:"));
    expect(warnings).toEqual([
      "warning: #36 touches the same area and is In review; expect to merge main (git merge origin/main) before ship",
    ]);
  });

  it("reports a failed lookup without refusing", () => {
    const lines = relatedStatusLines([
      { number: 99, kind: "pattern", why: "x", error: "not found" },
    ]);
    expect(lines).toEqual(["Related:", "  #99 (pattern): lookup failed: not found"]);
  });
});

describe("slug", () => {
  it("builds a short ASCII branch slug", () => {
    const long = slug("Add README pointing to PRD, architecture, and agent workflow");
    expect(long).toBe("add-readme-pointing-to-prd-architecture");
    expect(slug("`verify-trellis` skill für CLI")).toBe("verify-trellis-skill-fur-cli");
    expect(slug("!!!")).toBe("ticket");
  });
});

describe("parsePorcelainZ", () => {
  it("lists both sides of a rename", () => {
    const out = " M a.txt\0R  new.txt\0old.txt\0?? .trellis/evidence/3/P1.txt\0";
    const paths = ["a.txt", "new.txt", "old.txt", ".trellis/evidence/3/P1.txt"];
    expect(parsePorcelainZ(out)).toEqual(paths);
  });
});

/** `renderPrBody` with one passing proof whose evidence summary is `evidence`. */
function prBody(issue, evidence, hits, review = null, criteria = null) {
  return renderPrBody({
    issue,
    evidence: { summary: evidence, total: 1, failed: [] },
    hits,
    review,
    criteria,
  });
}

describe("renderPrBody", () => {
  it("closes the issue, folds the evidence under its count and lists protected paths", () => {
    const text = prBody(3, "| id |\n", [{ file: "tools/x.mjs", pattern: "tools/**" }]);
    expect(text.startsWith("Closes #3\n")).toBe(true);
    expect(text).toContain(
      "## Evidence\n\n1 proof, all as expected.\n\n<details><summary>Proof table and transcripts</summary>\n\n| id |\n\n</details>\n",
    );
    expect(text).toContain("## Protected paths\n\n- `tools/x.mjs` ← `tools/**`\n");
    expect(prBody(3, "", [])).toContain("## Protected paths\n\nnone\n");
  });

  it("renders the review section: verdict and counts, then reviewer and findings folded", () => {
    const review = {
      schema: 1,
      issue: 3,
      reviewer: "omp task/reviewer",
      changedHash: "a".repeat(64),
      verdict: "approve",
      findings: [
        { severity: "major", file: "tools/x.mjs", line: 4, summary: "a|b", resolution: "fixed" },
        {
          severity: "minor",
          file: "a`b.mjs",
          line: 1,
          summary: "fixes #12",
          resolution: "ticket:#9",
        },
        { severity: "nit", file: "docs/a.md", line: null, summary: "typo" },
      ],
    };
    const text = prBody(3, "", [], review);
    expect(text).toContain(
      [
        "## Review",
        "",
        "approve; 1 major fixed, 1 minor ticket:#9, 1 nit no resolution",
        "",
        "<details><summary>Reviewer and findings</summary>",
        "",
        "Reviewer: `omp task/reviewer`. Verdict: **approve**.",
        "",
        "| severity | where | finding | resolution |",
        "| --- | --- | --- | --- |",
        "| major | `tools/x.mjs:4` | `a\\|b` | `fixed` |",
        "| minor | `` a`b.mjs:1 `` | `fixes #12` | `ticket:#9` |",
        "| nit | `docs/a.md` | `typo` | – |",
        "",
        "</details>",
        "",
        "## Protected paths",
      ].join("\n"),
    );
    expect(text.indexOf("## Evidence")).toBeLessThan(text.indexOf("## Review"));
    expect(prBody(3, "", [], { ...review, findings: [] })).toContain(
      "approve; no findings\n\n<details><summary>Reviewer and findings</summary>\n\nReviewer: `omp task/reviewer`. Verdict: **approve**.\n\nNo findings.\n\n</details>\n",
    );
    expect(prBody(3, "", [])).toContain("## Review\n\nNo review recorded");
  });
});

describe("ship plan", () => {
  const native = { enabled: true, mode: "native" };
  const hit = { file: "tools/x.mjs", pattern: "tools/**" };
  const human = { path: "human", disarm: true, arm: false, wait: "required", status: "In review" };
  const fine = { problems: [], error: null };
  const green = { hits: [], autoMerge: native, protectedCheck: "success", armed: false };

  it("protected hits take the human path with a disarm step and list the files", () => {
    const plan = shipPlan({ hits: [hit], autoMerge: native, protectedCheck: null, armed: false });
    expect(plan).toEqual({ ...human, reason: "tools/x.mjs ← tools/**" });
  });

  it("no local hits but a failed protected-paths check take the human path", () => {
    for (const protectedCheck of ["failure", "cancelled", "timed_out"]) {
      const plan = shipPlan({ hits: [], autoMerge: native, protectedCheck, armed: false });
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
    });
    expect(shipPlan({ ...inputs, mergeRefused: false })).toMatchObject({ status: "In progress" });
    expect(shipPlan(inputs)).toMatchObject({ status: "In progress" });
  });

  it("autoMerge.enabled=false takes the human path", () => {
    const autoMerge = { enabled: false, mode: "native" };
    expect(shipPlan({ ...green, autoMerge })).toEqual({
      ...human,
      reason: "autoMerge.enabled is false in .trellis/policy.json",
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
      expect(shipPlan({ ...inputs, armed: false })).toMatchObject({ path: "human" });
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
    });
    const poll = { enabled: true, mode: "poll" };
    expect(shipPlan({ ...green, autoMerge: poll, ruleset: fine })).toMatchObject({
      path: "merge",
      arm: false,
      wait: "all",
    });
  });

  it("the human path waits for the required checks before awaiting a human merge", () => {
    for (const inputs of [
      { hits: [hit], autoMerge: native, protectedCheck: null },
      { hits: [], autoMerge: native, protectedCheck: "failure" },
      { hits: [], autoMerge: { enabled: false, mode: "native" }, protectedCheck: "success" },
    ]) {
      expect(shipPlan({ ...inputs, armed: false })).toMatchObject({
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
    const reason = humanCancelReason([{ file: "tools/x.mjs", pattern: "tools/**" }], "ignored");
    expect(line(reason)).toBe(
      `ship: cancelled auto-merge on PR #225, enabled by the code owner @AlxBiermann: it changes protected paths, so a human merges; ${again}`,
    );
  });

  it("a human path without hits gives the first line of the plan's reason, nothing after it", () => {
    const reason = humanCancelReason([], "ruleset main differs\n  rules.x: missing");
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
  readFileSync(join(import.meta.dirname, "..", ".github", "ruleset-main.json"), "utf8"),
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
    hits: [],
    autoMerge: { enabled: true, mode: "native" },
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
    const bin = mkdtempSync(join(tmpdir(), "trellis-ruleset-"));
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

describe("pr title", () => {
  const issue = (title, playbook, labels = []) => ({
    title,
    body: body({ Playbook: playbook }),
    labels: labels.map((name) => ({ name })),
  });

  it("feature with labels verify and correction is feat(verify)", () => {
    expect(prTitle(issue("Map lint", "feature", ["correction", "verify"]))).toBe(
      "feat(verify): Map lint",
    );
  });

  it("bugfix without a module label is fix", () => {
    expect(prTitle(issue("Fix x", "bugfix", ["correction"]))).toBe("fix: Fix x");
  });

  it("chore with process is chore(process)", () => {
    expect(prTitle(issue("Readme", "chore", ["process"]))).toBe("chore(process): Readme");
  });

  it("takes the first module label in module order, not label order", () => {
    expect(prTitle(issue("x", "feature", ["process", "gates"]))).toBe("feat(gates): x");
  });

  it("keeps a conventional title unchanged", () => {
    expect(prTitle(issue("fix(tools): x", "feature", ["verify"]))).toBe("fix(tools): x");
    expect(prTitle(issue("feat!: y", "chore"))).toBe("feat!: y");
  });

  it("returns null for an unknown playbook", () => {
    expect(prTitle(issue("x", "refactor"))).toBeNull();
    expect(prTitle(issue("x", "constructor"))).toBeNull();
    expect(prTitle({ title: "x", body: "", labels: [] })).toBeNull();
  });
});

describe("Scope fixtures", () => {
  const read = (path) => readFileSync(join(import.meta.dirname, "..", path), "utf8");

  /** The issue body the `main-red` job of gate.yml writes, rebuilt from its `echo` lines. */
  function mainRedBody() {
    const lines = read(".github/workflows/gate.yml").split("\n");
    const start = lines.findIndex((line) => line.trim() === "{");
    const end = lines.findIndex((line) => line.trim().startsWith('} > "$RUNNER_TEMP/body.md"'));
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return lines
      .slice(start + 1, end)
      .map((line) => {
        const echo = /^\s*echo(?: "(.*)")?$/.exec(line);
        expect(echo, `not a plain echo line: ${line}`).not.toBeNull();
        return (echo[1] ?? "").replace(/\\([`"\\$])/g, "$1");
      })
      .join("\n");
  }

  it("the main-red body gate.yml writes passes the strict lint, Scope included", () => {
    const body = mainRedBody();
    expect(body).toContain("## Scope\n\n- `**` whatever the failing run names\n");
    expect(lintTicketBody(body)).toEqual([]);
  });

  it("ticket-bad-related.md fails only on its ## Related line", () => {
    const errors = lintTicketBody(
      parseTicketFile(read("tools/fixtures/ticket-bad-related.md")).body,
    );
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^"## Related" line "- #2: /);
  });

  it("ticket-bad-scope.md fails only on its prose ## Scope line", () => {
    const errors = lintTicketBody(parseTicketFile(read("tools/fixtures/ticket-bad-scope.md")).body);
    expect(errors).toEqual([
      '"## Scope" line "Whatever the change needs." is not "- `<glob>` [note]"',
    ]);
  });
});

describe("proof line lint", () => {
  const proof = (lines) => lintTicketBody(body({ "Proof criteria": lines.join("\n") }));

  it("reports an indented criterion line and names it", () => {
    const errors = proof(["- [ ] **P1** valid", "  - [ ] **P2** nested"]);
    expect(errors).toEqual([
      '"## Proof criteria" line "  - [ ] **P2** nested" does not match "- [ ] **P<n>** <behavior>"',
    ]);
  });

  it("reports a numbered criterion line and names it", () => {
    const errors = proof(["- [ ] **P1** valid", "1. [ ] **P3** numbered"]);
    expect(errors).toEqual([
      '"## Proof criteria" line "1. [ ] **P3** numbered" does not match "- [ ] **P<n>** <behavior>"',
    ]);
  });

  it("accepts indented detail lines that name no criterion", () => {
    expect(proof(["- [ ] **P1** valid", "  - case one", "1. case two"])).toEqual([]);
  });
});

describe("start status", () => {
  const url = "https://github.com/o/r/pull/9";
  const pr = (checks) => ({ url, checks });

  it("Ready starts and sets In progress", () => {
    expect(startStatusDecision({ status: "Ready", pr: null })).toEqual({
      start: true,
      setStatus: true,
      disarm: false,
    });
  });

  it("In progress resumes without a status change", () => {
    expect(startStatusDecision({ status: "In progress", pr: null })).toEqual({
      start: true,
      setStatus: false,
      disarm: false,
    });
  });

  it("In review with a failing or a pending required check resumes and disarms", () => {
    for (const checks of [["pass", "fail"], ["pending", "pass"], ["cancel"], ["unknown"], []]) {
      expect(startStatusDecision({ status: "In review", pr: pr(checks) })).toEqual({
        start: true,
        setStatus: true,
        disarm: true,
      });
    }
  });

  it("In review without an open PR resumes", () => {
    expect(startStatusDecision({ status: "In review", pr: null })).toEqual({
      start: true,
      setStatus: true,
      disarm: false,
    });
  });

  it("In review with all required checks green refuses and names the PR URL", () => {
    for (const checks of [
      ["pass", "pass"],
      ["pass", "skipping"],
    ]) {
      expect(startStatusDecision({ status: "In review", pr: pr(checks) })).toEqual({
        start: false,
        cause: `awaiting human merge: ${url}`,
      });
    }
  });

  it("Backlog, Done and no status refuse", () => {
    for (const status of ["Backlog", "Done", null]) {
      const decision = startStatusDecision({ status, pr: null });
      expect(decision.start).toBe(false);
      expect(decision.cause).toContain(`status is "${status ?? "none"}"`);
    }
  });

  it("a main-red ticket starts from any status but still refuses a green In review PR", () => {
    for (const status of [null, "Backlog", "Done"]) {
      expect(startStatusDecision({ status, pr: null, mainRed: true })).toEqual({
        start: true,
        setStatus: true,
        disarm: false,
      });
    }
    expect(startStatusDecision({ status: "In review", pr: pr(["fail"]), mainRed: true })).toEqual({
      start: true,
      setStatus: true,
      disarm: true,
    });
    expect(
      startStatusDecision({ status: "In review", pr: pr(["pass"]), mainRed: true }).start,
    ).toBe(false);
  });
});

describe("check start wait", () => {
  const pr = 12;
  const minute = 60 * 1000;

  it("P1: waits up to 10 min while no required check has appeared", () => {
    expect(CHECK_START_LIMIT_MS).toBe(10 * minute);
    for (const elapsedMs of [0, 85 * 1000, 4 * minute, CHECK_START_LIMIT_MS - 1]) {
      const printed = Math.floor(elapsedMs / minute);
      const decision = checkStartDecision({ elapsedMs, seen: false, printed, pr, required: true });
      expect(decision).toEqual({ action: "wait", progress: null, printed });
    }
  });

  it("P1: prints one progress line per started minute while it waits", () => {
    const lines = [];
    let printed = 0;
    for (let elapsedMs = 0; elapsedMs < CHECK_START_LIMIT_MS; elapsedMs += 5000) {
      const decision = checkStartDecision({ elapsedMs, seen: false, printed, pr, required: true });
      expect(decision.action).toBe("wait");
      if (decision.progress !== null) lines.push(decision.progress);
      printed = decision.printed;
    }
    expect(lines).toHaveLength(9);
    expect(lines[0]).toBe(
      "ship: no required checks on PR #12 yet after 1 min; waiting up to 10 min",
    );
    expect(lines[8]).toBe(
      "ship: no required checks on PR #12 yet after 9 min; waiting up to 10 min",
    );
    // A poll that skipped a minute boundary still prints one line, for the current minute.
    const late = checkStartDecision({ elapsedMs: 3.5 * minute, seen: false, printed: 1, pr });
    expect(late).toEqual({
      action: "wait",
      progress: "ship: no checks on PR #12 yet after 3 min; waiting up to 10 min",
      printed: 3,
    });
  });

  it("P1: watches as soon as a check appeared, also after the limit", () => {
    for (const elapsedMs of [0, CHECK_START_LIMIT_MS, 2 * CHECK_START_LIMIT_MS]) {
      const decision = checkStartDecision({
        elapsedMs,
        seen: true,
        printed: 0,
        pr,
        required: true,
      });
      expect(decision).toEqual({ action: "watch" });
    }
  });

  it("P1: refuses after the limit, naming the PR and the limit", () => {
    for (const elapsedMs of [CHECK_START_LIMIT_MS, CHECK_START_LIMIT_MS + 5000]) {
      const decision = checkStartDecision({
        elapsedMs,
        seen: false,
        printed: 9,
        pr,
        required: true,
      });
      expect(decision).toEqual({
        action: "refuse",
        cause: "no required checks reported on PR #12 after 10 min",
        next: expect.stringContaining(
          "close and reopen the PR (or push a commit), then ship again",
        ),
      });
    }
    const all = checkStartDecision({
      elapsedMs: CHECK_START_LIMIT_MS,
      seen: false,
      printed: 9,
      pr,
    });
    expect(all.cause).toBe("no checks reported on PR #12 after 10 min");
  });
});

describe("ship merge wait: review required, cancelled protected-paths runs", () => {
  const minute = 60 * 1000;
  const open = { state: "OPEN", mergeStateStatus: "BLOCKED", reviewDecision: "REVIEW_REQUIRED" };
  const decide = (view, minutes) =>
    mergeWaitDecision({ view, elapsedMs: minutes * minute, pr: 12, repo: "o/r" });

  it("waits while a review is required for less than 2 min after the checks went green", () => {
    expect(decide(open, 0)).toEqual({ action: "wait" });
    expect(decide(open, 1.9)).toEqual({ action: "wait" });
  });

  it("refuses at 2 min of review required, naming the protected-paths run and the setting", () => {
    const decision = decide(open, 2);
    expect(decision.action).toBe("refuse");
    expect(decision.cause).toBe(
      "PR #12 still needs an approving review 2 min after its checks went green",
    );
    expect(decision.next).toContain("the protected-paths run on PR #12");
    expect(decision.next).toContain(
      "can_approve_pull_request_reviews in .github/repo-settings.json",
    );
    expect(decision.next).toContain("node tools/setup/github.mjs --apply");
  });

  it("an approved or unreviewed PR waits for the merge; a merged one is done", () => {
    for (const reviewDecision of ["APPROVED", "", null]) {
      expect(decide({ ...open, reviewDecision }, 5)).toEqual({ action: "wait" });
    }
    expect(decide({ ...open, state: "MERGED" }, 20)).toEqual({ action: "merged" });
  });

  it("closed, behind, dirty and the 15-min timeout refuse as before", () => {
    const approved = { ...open, reviewDecision: "APPROVED" };
    expect(decide({ ...approved, state: "CLOSED" }, 0)).toEqual({
      action: "refuse",
      cause: "PR #12 was closed without merging",
      next: "reopen it, then ship again",
    });
    for (const mergeStateStatus of ["BEHIND", "DIRTY"]) {
      expect(decide({ ...approved, mergeStateStatus }, 0)).toEqual({
        action: "refuse",
        cause: "main moved: run `node tools/ticket.mjs ship` again",
        next: `PR #12 merge state is ${mergeStateStatus}; ship merges origin/main and pushes again`,
      });
    }
    expect(decide(approved, 15)).toEqual({ action: "wait" });
    expect(decide(approved, 15.1)).toEqual({
      action: "refuse",
      cause: "PR #12 is not merged after 15 min",
      next: "inspect gh pr view 12 -R o/r (open review threads block the merge), then ship again",
    });
  });

  it("the human path names the code owner and the bypass while a review is required", () => {
    expect(humanMergeHint("REVIEW_REQUIRED", "AlxBiermann")).toBe(
      'waiting for: an approving review by @AlxBiermann (code owner); a PR @AlxBiermann opened merges through the admin bypass ("Merge without waiting for requirements to be met")',
    );
    expect(humanMergeHint("REVIEW_REQUIRED", undefined)).toMatch(/^waiting for: .*a code owner/);
    for (const decision of ["APPROVED", "CHANGES_REQUESTED", "", null]) {
      expect(humanMergeHint(decision, "AlxBiermann")).toBeNull();
    }
  });

  it("skips cancelled protected-paths runs; the latest other run decides", () => {
    const run = (id, status, conclusion = null) => ({ id, status, conclusion });
    expect(protectedCheckConclusion([])).toBeNull();
    expect(protectedCheckConclusion([run(1, "completed", "cancelled")])).toBeNull();
    expect(
      protectedCheckConclusion([run(1, "completed", "success"), run(2, "completed", "cancelled")]),
    ).toBe("success");
    expect(
      protectedCheckConclusion([run(3, "completed", "cancelled"), run(2, "queued")]),
    ).toBeNull();
    expect(
      protectedCheckConclusion([run(1, "completed", "success"), run(2, "completed", "failure")]),
    ).toBe("failure");
    expect(protectedCheckConclusion([run(1, "completed")])).toBe("unknown");
  });
});

describe("pr edit", () => {
  const pr = {
    number: 3,
    url: "https://x/pull/3",
    title: "fix: t",
    body: "Closes #3\n\n## Notes\n",
  };

  it("P4: an open PR with the same title and body needs no edit", () => {
    expect(prNeedsEdit(pr, "fix: t", "Closes #3\n\n## Notes\n")).toBe(false);
    // GitHub keeps CRLF from the web editor and may drop the final newline.
    const fromWeb = { ...pr, body: "Closes #3\r\n\r\n## Notes" };
    expect(prNeedsEdit(fromWeb, "fix: t", "Closes #3\n\n## Notes\n")).toBe(false);
  });

  it("P4: a changed title or body needs an edit", () => {
    expect(prNeedsEdit(pr, "fix: other", pr.body)).toBe(true);
    expect(prNeedsEdit(pr, pr.title, "Closes #3\n\n## Evidence\n")).toBe(true);
    expect(prNeedsEdit({ ...pr, body: null }, pr.title, pr.body)).toBe(true);
  });
});

describe("rerun safety", () => {
  const status = { field: "Status", name: "Ready" };
  const size = { field: "Size", name: "S" };

  function newOps(existing, { failOn = null, existingStatus = null } = {}) {
    const calls = [];
    const step = (name, result) => (arg) => {
      calls.push(arg === undefined ? name : `${name} ${typeof arg === "object" ? arg.name : arg}`);
      if (failOn === name) throw new Refusal(`${name} failed`, "check gh auth status");
      return result;
    };
    const ops = {
      findOpenIssue: step("find", existing),
      itemStatus: () => existingStatus,
      createIssue: step("create", { number: 12, url: "https://x/issues/12" }),
      addItem: step("item-add", "ITEM"),
      set: (itemId, option) => step("set")(option),
      settle: step("settle"),
      ensureStatus: (n, url, option) => step("ensure")(option),
      itemAddCommand: (url) => `gh project item-add 1 --owner o --url ${url}`,
      say: (text) => calls.push(`say ${text}`),
    };
    return { ops, calls };
  }

  function refusal(fn) {
    try {
      fn();
    } catch (error) {
      if (error instanceof Refusal) return error;
      throw error;
    }
    throw new Error("expected a refusal");
  }

  it("new with an open issue of the same title reuses it and never creates", () => {
    for (const existingStatus of [null, "Backlog", "Ready"]) {
      const { ops, calls } = newOps({ number: 7, url: "https://x/issues/7" }, { existingStatus });
      const n = newTicket({ title: "t", fieldOptions: [size], statusOption: status }, ops);
      expect(n).toBe(7);
      expect(calls.some((c) => c.startsWith("create"))).toBe(false);
      expect(calls).toEqual([
        "find t",
        "say new: #7 has this title and is open; reusing it (body, labels, milestone unchanged)",
        "item-add https://x/issues/7",
        "set S",
        "set Ready",
        "settle",
        "ensure Ready",
      ]);
    }
  });

  it("new refuses to reuse a same-title issue that is in work and changes nothing", () => {
    for (const existingStatus of ["In progress", "In review", "Done"]) {
      const { ops, calls } = newOps({ number: 7, url: "https://x/issues/7" }, { existingStatus });
      const error = refusal(() =>
        newTicket({ title: "t", fieldOptions: [size], statusOption: status }, ops),
      );
      expect(error.message).toBe(
        `#7 has this title and is ${existingStatus}; new does not touch a ticket in work`,
      );
      expect(calls).toEqual(["find t"]);
    }
  });

  it("new without one creates the issue once", () => {
    const { ops, calls } = newOps(null);
    expect(newTicket({ title: "t", fieldOptions: [], statusOption: status }, ops)).toBe(12);
    expect(calls.filter((c) => c === "create")).toHaveLength(1);
  });

  it("a board failure after creation names the issue and the item-add command", () => {
    const { ops } = newOps(null, { failOn: "item-add" });
    const error = refusal(() =>
      newTicket({ title: "t", fieldOptions: [], statusOption: status }, ops),
    );
    expect(error.message).toBe("#12 created, not on board:\nitem-add failed");
    expect(error.next).toContain("check gh auth status; then run the same new command again");
    expect(error.next).toContain("gh project item-add 1 --owner o --url https://x/issues/12");
  });

  it("a field failure after item-add says the issue is on the board", () => {
    const { ops } = newOps({ number: 7, url: "https://x/issues/7" }, { failOn: "set" });
    const error = refusal(() =>
      newTicket({ title: "t", fieldOptions: [size], statusOption: status }, ops),
    );
    expect(error.message).toBe("#7 reused, on board, fields not set:\nset failed");
  });

  it("new lets an unexpected error through unchanged", () => {
    const { ops } = newOps(null);
    ops.addItem = () => {
      throw new TypeError("bug");
    };
    expect(() => newTicket({ title: "t", fieldOptions: [], statusOption: status }, ops)).toThrow(
      TypeError,
    );
  });

  function blockOps(lastComment) {
    const calls = [];
    const comments = lastComment === null ? [] : [lastComment];
    const ops = {
      addLabel: () => calls.push("label"),
      setStatus: () => calls.push("status"),
      writeMarker: () => calls.push("marker"),
      lastComment: () => comments.at(-1) ?? null,
      postComment: (text) => {
        calls.push("comment");
        comments.push(text);
      },
    };
    return { ops, calls };
  }

  it("block sets the label and status before the comment", () => {
    const { ops, calls } = blockOps(null);
    expect(blockTicket("question\n", ops)).toBe(true);
    expect(calls).toEqual(["label", "status", "marker", "comment"]);
  });

  it("a second block with the same question posts no second comment", () => {
    const { ops, calls } = blockOps(null);
    blockTicket("question\n", ops);
    expect(blockTicket("question\n", ops)).toBe(false);
    expect(calls.filter((c) => c === "comment")).toHaveLength(1);
    expect(calls.slice(4)).toEqual(["label", "status", "marker"]);
  });

  it("block with a different last comment posts the comment", () => {
    const { ops, calls } = blockOps("an answer from a human");
    expect(blockTicket("question\n", ops)).toBe(true);
    expect(calls).toContain("comment");
  });
});

describe("pr body notes", () => {
  const generated = prBody(3, "| id |\n", []);

  it("a body without extra sections renders exactly like renderPrBody", () => {
    expect(mergePrBody(null, generated)).toBe(generated);
    expect(mergePrBody(prBody(3, "| old |\n", []), generated)).toBe(generated);
  });

  it("keeps a hand-added Notes section after the generated sections", () => {
    const old = `${prBody(3, "| old |\n", [])}\n## Notes\n\nCloses #44\n\n- token note\n`;
    const merged = mergePrBody(old, generated);
    expect(merged).toBe(`${generated.trimEnd()}\n\n## Notes\n\nCloses #44\n\n- token note\n`);
    expect(merged.indexOf("## Protected paths")).toBeLessThan(merged.indexOf("## Notes"));
  });

  it("replaces old Evidence, Review and Protected paths sections instead of duplicating them", () => {
    const stale = prBody(3, "| stale |\n", [{ file: "a", pattern: "a" }]);
    const old = stale.replace("## Review", "## Notes\n\nkeep\n\n## Review");
    const merged = mergePrBody(old, generated);
    for (const heading of ["## Evidence", "## Review", "## Protected paths", "## Notes"]) {
      expect(merged.split(heading)).toHaveLength(2);
    }
    expect(merged).not.toContain("stale");
    expect(merged).not.toContain("`a` ← `a`");
    expect(merged.endsWith("## Notes\n\nkeep\n")).toBe(true);
  });

  it("does not split a kept section at a heading inside fenced code", () => {
    const old = `${generated}\n## Notes\n\n\`\`\`md\n## Evidence\n\`\`\`\n`;
    expect(mergePrBody(old, generated)).toBe(
      `${generated.trimEnd()}\n\n## Notes\n\n\`\`\`md\n## Evidence\n\`\`\`\n`,
    );
  });
});

describe("shipProtectedHits: base policy and head policy", () => {
  const base = { protectedPaths: [".github/**", "tools/**", ".trellis/policy.json"] };

  it("a head policy without tools/** still hits tools/x.mjs when the base policy lists it", () => {
    const head = { protectedPaths: [".github/**", ".trellis/policy.json"] };
    const files = ["tools/x.mjs", ".trellis/policy.json", "README.md"];
    expect(shipProtectedHits(files, base, head)).toEqual([
      { file: "tools/x.mjs", pattern: "tools/**" },
      { file: ".trellis/policy.json", pattern: ".trellis/policy.json" },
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

describe("coverage --root", () => {
  const ticket = join(import.meta.dirname, "ticket.mjs");
  // coverage judges with this repo's policy: these tests hold for any branchPrefix.
  const PREFIX = loadPolicy().branchPrefix;
  // Outside GitHub Actions, so the branch comes from the checkout, never GITHUB_HEAD_REF.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, NO_COLOR: "1" };
  const coverage = (args, extraEnv = {}) =>
    spawnSync(process.execPath, [ticket, "coverage", ...args], {
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    });

  it("rejects a root that is not a directory", () => {
    const dir = mkdtempSync(join(tmpdir(), "trellis-coverage-"));
    try {
      writeFileSync(join(dir, "file"), "");
      for (const root of [join(dir, "missing"), join(dir, "file")]) {
        const result = coverage(["--root", root]);
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(`${root} is not a directory`);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the branch of the root, not of the cwd", () => {
    const dir = mkdtempSync(join(tmpdir(), "trellis-coverage-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
      const result = coverage(["--root", dir]);
      expect(result.stderr).toBe("");
      expect(result.stdout).toBe(`coverage: not an ${PREFIX}<N>-… branch, nothing to check\n`);
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the bundle of the root's <prefix><N>-… branch against issue N", () => {
    const dir = mkdtempSync(join(tmpdir(), "trellis-coverage-"));
    try {
      execFileSync("git", ["init", "-q", "-b", `${PREFIX}7-probe`], { cwd: dir });
      // A stub `gh` that answers `issue view 7` with two proof criteria.
      const bin = join(dir, "bin");
      mkdirSync(bin);
      const issue = {
        number: 7,
        title: "probe",
        body: "## Proof criteria\n\n- [ ] **P1** one\n- [ ] **P2** two\n",
        state: "OPEN",
        url: "https://example.invalid/7",
        labels: [],
      };
      writeFileSync(join(bin, "gh"), `#!/bin/sh\ncat <<'EOF'\n${JSON.stringify(issue)}\nEOF\n`);
      chmodSync(join(bin, "gh"), 0o755);
      const stubbed = { PATH: `${bin}:${process.env.PATH}` };

      const none = coverage(["--root", dir], stubbed);
      expect(none.stderr).toContain("no evidence for P1, P2 of #7");
      expect(none.status).toBe(1);

      const run = (id) => ({
        id,
        claim: "probe",
        command: "true",
        expectExit: 0,
        exitCode: 0,
        transcript: `.trellis/evidence/7/${id}.txt`,
        sourceHash: "a".repeat(64),
      });
      const evidenceDir = join(dir, ".trellis", "evidence", "7");
      const bundle = (runs) => {
        for (const r of runs) writeFileSync(join(dir, r.transcript), "");
        writeFileSync(
          join(evidenceDir, "evidence.json"),
          JSON.stringify({ schema: 1, issue: 7, runs }),
        );
      };
      mkdirSync(evidenceDir, { recursive: true });
      bundle([run("P1")]);
      const partial = coverage(["--root", dir], stubbed);
      expect(partial.stderr).toContain("no evidence for P2 of #7");
      expect(partial.status).toBe(1);

      bundle([run("P1"), run("P2")]);
      const writeCriteria = (record) =>
        writeFileSync(join(evidenceDir, "criteria.json"), JSON.stringify(record));
      const at = "2026-11-18";
      const frozen = freezeCriteria({ issue: 7, criteria: normaliseCriteria(issue.body), at });
      writeCriteria(frozen);
      const full = coverage(["--root", dir], stubbed);
      expect(full.stderr).toBe("");
      expect(full.stdout).toBe(
        "coverage: P1, P2 captured for #7\ncoverage: proof criteria are the ones frozen at start\n",
      );
      expect(full.status).toBe(0);

      const before = freezeCriteria({
        issue: 7,
        criteria: "- [ ] **P1** one\n- [ ] **P2** zwei",
        at,
      });
      writeCriteria(before);
      const changed = coverage(["--root", dir], stubbed);
      expect(changed.stderr).toContain("the proof criteria of #7 changed after start");
      expect(changed.stderr).toContain('ship --criteria-changed "<reason>"');
      expect(changed.status).toBe(1);

      const liveHash = criteriaHash(issue.body);
      writeCriteria(recordCriteriaChange(before, { liveHash, reason: "P2 in English", at }));
      const recorded = coverage(["--root", dir], stubbed);
      expect(recorded.stderr).toBe("");
      expect(recorded.stdout).toContain(
        "coverage: proof criteria are changed after start: P2 in English\n",
      );
      expect(recorded.status).toBe(0);

      writeCriteria({ ...frozen, criteria: "- [ ] **P1** one" });
      const tampered = coverage(["--root", dir], stubbed);
      expect(tampered.stderr).toContain("the frozen proof criteria of #7 are invalid");
      expect(tampered.stderr).toContain('"hash" is not the sha256 of "criteria"');
      expect(tampered.status).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("criteria hash", () => {
  const criteria = SECTIONS["Proof criteria"];

  it("keeps the hash when a box is ticked or unticked", () => {
    const unticked = body({ "Proof criteria": criteria.replace("- [x]", "- [ ]") });
    const ticked = body({ "Proof criteria": criteria.replaceAll("- [ ]", "- [x]") });
    expect(criteriaHash(ticked)).toBe(criteriaHash(unticked));
    expect(criteriaHash(body())).toBe(criteriaHash(unticked));
    expect(criteriaHash(body({ "Proof criteria": criteria.replace("- [x]", "- [X]") }))).toBe(
      criteriaHash(unticked),
    );
  });

  it("keeps the hash with CRLF endings and trailing spaces", () => {
    const crlf = body().replace(/\n/g, "\r\n");
    const trailing = body({ "Proof criteria": criteria.replace(/\n/g, "  \t\n") + "   " });
    expect(criteriaHash(crlf)).toBe(criteriaHash(body()));
    expect(criteriaHash(trailing)).toBe(criteriaHash(body()));
  });

  it("changes the hash when a word in a criterion changes", () => {
    const edited = body({ "Proof criteria": criteria.replace("names", "mentions") });
    expect(criteriaHash(edited)).not.toBe(criteriaHash(body()));
    expect(criteriaHash(body())).toBe(textHash(normaliseCriteria(body())));
    expect(normaliseCriteria(body())).toBe(criteria.replace("- [x]", "- [ ]"));
  });

  it("keeps the proof id of a box ticked with [X], as it keeps the hash", () => {
    const upper = body({ "Proof criteria": criteria.replace("- [ ]", "- [X]") });
    expect(criteriaHash(upper)).toBe(criteriaHash(body()));
    expect(proofIds(upper)).toEqual(["P1", "P2"]);
    expect(lintTicketBody(upper)).toEqual([]);
  });

  it("throws on a body without the section", () => {
    expect(() => criteriaHash(body({ "Proof criteria": null }))).toThrow(
      'the body has no "## Proof criteria" section',
    );
    expect(() => criteriaHash(body({ "Proof criteria": "<!-- only a comment -->" }))).toThrow(
      "Proof criteria",
    );
  });
});

describe("criteria verdict", () => {
  const frozen = freezeCriteria({ issue: 7, criteria: "- [ ] **P1** one", at: "2026-11-18" });
  const other = textHash("- [ ] **P1** one, sharper");

  it("passes the frozen hash", () => {
    expect(frozen.hash).toBe(textHash("- [ ] **P1** one"));
    expect(criteriaVerdict({ frozen, liveHash: frozen.hash, issue: 7 })).toEqual({
      ok: true,
      reason: null,
    });
  });

  it("fails a different hash without a recorded change and names --criteria-changed", () => {
    const verdict = criteriaVerdict({ frozen, liveHash: other, issue: 7 });
    expect(verdict.ok).toBe(false);
    expect(verdict.cause).toContain("the proof criteria of #7 changed after start");
    expect(verdict.cause).toContain(".trellis/evidence/7/criteria.json");
    expect(verdict.next).toContain('ship --criteria-changed "<reason>"');
  });

  it("passes the hash of the last change and returns its reason", () => {
    const changed = recordCriteriaChange(frozen, { liveHash: other, reason: "sharper", at: "x" });
    expect(changed.changes).toEqual([{ at: "x", hash: other, reason: "sharper" }]);
    expect(criteriaVerdict({ frozen: changed, liveHash: other, issue: 7 })).toEqual({
      ok: true,
      reason: "sharper",
    });
    const third = textHash("- [ ] **P1** three");
    expect(criteriaVerdict({ frozen: changed, liveHash: third, issue: 7 }).ok).toBe(false);
    expect(recordCriteriaChange(changed, { liveHash: other, reason: "again", at: "y" })).toBe(null);
  });

  it("fails a missing frozen file and names start", () => {
    const verdict = criteriaVerdict({ frozen: null, liveHash: other, issue: 7 });
    expect(verdict.ok).toBe(false);
    expect(verdict.cause).toContain("#7 has no frozen proof criteria");
    expect(verdict.next).toContain("node tools/ticket.mjs start 7");
  });

  it("requires a frozen file unless the judge on origin/main predates criteria.json", () => {
    expect(criteriaRequired(null)).toBe(true);
    expect(criteriaRequired('const CRITERIA_FILE = "criteria.json";')).toBe(true);
    expect(criteriaRequired('const REVIEW_FILE = "review.json";')).toBe(false);
  });
});

describe("trusted main-red", () => {
  const labels = [{ name: "main-red" }];

  it("trusts a main-red issue the Actions bot filed (gh JSON and REST)", () => {
    expect(trustedMainRed({ labels, author: { is_bot: true, login: "app/github-actions" } })).toBe(
      true,
    );
    expect(trustedMainRed({ labels, user: { login: "github-actions[bot]", type: "Bot" } })).toBe(
      true,
    );
  });

  it("does not trust a self-labelled issue, another bot, or a CI issue without the label", () => {
    expect(trustedMainRed({ labels, author: { is_bot: false, login: "AlxBiermann" } })).toBe(false);
    expect(trustedMainRed({ labels, author: { is_bot: true, login: "app/dependabot" } })).toBe(
      false,
    );
    expect(trustedMainRed({ labels, author: { is_bot: false, login: "app/github-actions" } })).toBe(
      false,
    );
    expect(trustedMainRed({ labels })).toBe(false);
    expect(
      trustedMainRed({ labels: [], author: { is_bot: true, login: "app/github-actions" } }),
    ).toBe(false);
  });
});

describe("resume notice", () => {
  it("names the branch and the count and lists the commits", () => {
    expect(resumeNotice("agent/7-x", ["b2 feat: two", "a1 feat: one"])).toBe(
      "resuming agent/7-x: 2 commits not on main\n  b2 feat: two\n  a1 feat: one",
    );
    expect(resumeNotice("agent/7-x", ["a1 feat: one"])).toBe(
      "resuming agent/7-x: 1 commit not on main\n  a1 feat: one",
    );
    expect(resumeNotice("agent/7-x", [])).toBe("resuming agent/7-x: 0 commits not on main");
  });

  it("lists at most 20 commits, the newest", () => {
    const commits = Array.from({ length: 25 }, (_, i) => `c${i} commit ${i}`);
    const lines = resumeNotice("agent/7-x", commits).split("\n");
    expect(lines[0]).toBe("resuming agent/7-x: 25 commits not on main (newest 20 shown)");
    expect(lines.slice(1)).toEqual(commits.slice(0, 20).map((c) => `  ${c}`));
  });
});

describe("criteria section", () => {
  const text = "- [ ] **P1** one\n- [ ] **P2** `two`";
  const frozen = freezeCriteria({ issue: 7, criteria: text, at: "2026-11-18" });

  it("shows the frozen hash and date and no change for the frozen text", () => {
    expect(criteriaSection(frozen, text)).toBe(
      [
        `Frozen at \`start\` on 2026-11-18: sha256 \`${frozen.hash}\` (\`.trellis/evidence/7/criteria.json\`).`,
        "",
        "The live criteria equal the frozen ones.",
      ].join("\n"),
    );
  });

  it("lists each change with date and reason and the removed and added lines", () => {
    const live = "- [ ] **P1** one, sharper\n- [ ] **P2** `two`\n- [ ] **P3** three";
    const first = recordCriteriaChange(frozen, {
      liveHash: textHash("- [ ] **P1** one, sharp"),
      reason: "P1 was vague",
      at: "2026-11-19",
    });
    const changed = recordCriteriaChange(first, {
      liveHash: textHash(live),
      reason: "fixes #47\n<!-- needs\rP3",
      at: "2026-11-20",
    });
    const section = criteriaSection(changed, live);
    expect(section).toContain(
      [
        "Changed after `start` (`ship --criteria-changed`):",
        "",
        "| date | now sha256 | reason |",
        "| --- | --- | --- |",
        `| 2026-11-19 | \`${textHash("- [ ] **P1** one, sharp").slice(0, 12)}\` | \`P1 was vague\` |`,
        // A reason renders as inline code: no closing keyword, mention or comment takes effect.
        `| 2026-11-20 | \`${textHash(live).slice(0, 12)}\` | \`fixes #47 <!-- needs P3\` |`,
      ].join("\n"),
    );
    expect(section).toContain(
      "```diff\n-- [ ] **P1** one\n+- [ ] **P1** one, sharper\n+- [ ] **P3** three\n```",
    );
  });

  it("is part of the PR body before the evidence and replaces an old one on re-ship", () => {
    const section = criteriaSection(frozen, text);
    const generated = prBody(7, "| id |\n", [], null, section);
    expect(generated).toContain(`Closes #7\n\n## Proof criteria\n\n${section}\n\n## Evidence`);
    const stale = prBody(7, "| id |\n", [], null, "stale criteria");
    const merged = mergePrBody(`${stale}\n## Notes\n\nkeep\n`, generated);
    expect(merged.split("## Proof criteria")).toHaveLength(2);
    expect(merged).not.toContain("stale criteria");
    expect(merged.endsWith("## Notes\n\nkeep\n")).toBe(true);
  });

  it("says when nothing is frozen (transition)", () => {
    expect(criteriaSection(null, text)).toContain("Not frozen");
  });
});

// A stub `gh` for scratch repos: answers from `state.json` next to it, writes Status changes back,
// and fails on any call it does not know, so a test sees every new GitHub call.
const STUB_GH = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const file = path.join(__dirname, "state.json");
const state = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const flag = (name) => args[args.indexOf(name) + 1];
const out = (value) => {
  process.stdout.write(JSON.stringify(value) + "\\n");
  process.exit(0);
};
// Only the fields asked for with --json, as gh answers: a field the tool forgets to request is absent.
const pick = (record) =>
  Object.fromEntries(flag("--json").split(",").map((key) => [key, record[key]]));
const [group, verb] = args;
if (group === "issue" && verb === "view") {
  const issue = state.issues[args[2]];
  if (issue) out(pick(issue));
}
if (group === "issue" && verb === "list") {
  if (!args.includes("--label")) {
    out(Object.values(state.issues).filter((i) => i.state === "OPEN").map(pick));
  }
  out(flag("--label") === "main-red" ? state.red.map(pick) : []);
}
if (group === "issue" && verb === "comment") {
  const body = fs.readFileSync(flag("--body-file"), "utf8");
  (state.comments ??= []).push({ issue: Number(args[2]), body });
  fs.writeFileSync(file, JSON.stringify(state));
  out({});
}
if (group === "pr" && verb === "list") {
  out(flag("--state") === "merged" ? ((state.merged ?? {})[flag("--head")] ?? []) : (state.prs ?? []));
}
if (group === "project" && verb === "item-edit") {
  const item = state.items.find((i) => "I" + i.number === flag("--id"));
  item.status = flag("--single-select-option-id");
  fs.writeFileSync(file, JSON.stringify(state));
  out({});
}
if (group === "api" && verb === "graphql") {
  const query = args.find((a) => a.startsWith("query=")) ?? "";
  if (query.includes("fields(first:")) {
    const field = (id, name, names) => ({ id, name, options: names.map((n) => ({ id: n, name: n })) });
    const status = field("STATUS", "Status", ["Backlog", "Ready", "In progress", "In review", "Done"]);
    const priority = field("PRIORITY", "Priority", ["P0", "P1", "P2"]);
    const nodes = [status, priority];
    out({ data: { repositoryOwner: { projectV2: { id: "PROJECT", fields: { nodes } } } } });
  }
  const node = (i) => ({
    id: "I" + i.number,
    content: { number: i.number, state: "OPEN", title: state.issues[i.number].title,
      repository: { nameWithOwner: state.repo } },
    status: i.status ? { name: i.status } : null,
    priority: null,
  });
  if (query.includes("projectItems")) {
    const n = Number(args.find((a) => a.startsWith("number=")).slice(7));
    const items = state.items.filter((i) => i.number === n);
    const nodes = items.map((i) => ({ id: "I" + n, project: { number: state.project }, status: node(i).status }));
    out({ data: { repository: { issue: { projectItems: { nodes } } } } });
  }
  const page = { pageInfo: { hasNextPage: false, endCursor: null }, nodes: state.items.map(node) };
  out({ data: { repositoryOwner: { projectV2: { items: page } } } });
}
process.stderr.write("stub gh: unexpected call: " + args.join(" ") + "\\n");
process.exit(1);
`;

/**
 * A scratch clone of this repo's `tools/` and policy with a bare `origin` and the stub `gh` first
 * on PATH. `oldJudge`: origin/main's evidence-bundle module predates `criteria.json` (its working
 * tree copy is the current one, uncommitted). `pnpm`: main also holds a dependency-free
 * `package.json` with its `pnpm-lock.yaml` and ignores `node_modules/`, so `pnpm install
 * --frozen-lockfile` passes in its checkouts. Git reads no global or system config.
 */
function scratchRepo({ oldJudge = false, pnpm = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "trellis-scratch-"));
  const repo = join(dir, "repo");
  const bin = join(dir, "bin");
  mkdirSync(bin);
  const source = join(import.meta.dirname, "..");
  const skip = /[\\/](vendor|fixtures)$|\.test\.mjs$/;
  cpSync(join(source, "tools"), join(repo, "tools"), {
    recursive: true,
    filter: (path) => !skip.test(path),
  });
  // This repo's policy with the identity and tracker the stub gh models (the shared login, Project
  // items), whatever this repo itself selects.
  const repoPolicy = JSON.parse(readFileSync(join(source, ".trellis", "policy.json"), "utf8"));
  const scratchPolicy = {
    ...repoPolicy,
    identity: { agent: "shared" },
    tracker: { adapter: "github-project" },
  };
  mkdirSync(join(repo, ".trellis"), { recursive: true });
  writeFileSync(
    join(repo, ".trellis", "policy.json"),
    `${JSON.stringify(scratchPolicy, null, 2)}\n`,
  );
  const policy = loadPolicy(repo);
  const env = {
    PATH: `${bin}${delimiter}${process.env.PATH}`,
    HOME: process.env.HOME,
    NO_COLOR: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    // Never the owner's App config: a scratch policy that says "app" must refuse, not mint.
    TRELLIS_APP_CONFIG: "/nonexistent/agent-app.json",
  };
  const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", env });
  git("init", "-q", "-b", "main");
  git("config", "user.name", "probe");
  git("config", "user.email", "probe@example.invalid");
  const bundleModule = join(repo, "tools", "lib", "evidence-bundle.mjs");
  const current = readFileSync(bundleModule, "utf8");
  if (oldJudge) writeFileSync(bundleModule, "// the judge before frozen proof criteria\n");
  if (pnpm) {
    writeFileSync(join(repo, "package.json"), '{ "name": "scratch", "private": true }\n');
    writeFileSync(join(repo, ".gitignore"), "node_modules/\n");
    execFileSync("pnpm", ["install", "--prefer-offline"], { cwd: repo, env, stdio: "ignore" });
  }
  git("add", "-A");
  git("commit", "-qm", "main");
  if (oldJudge) writeFileSync(bundleModule, current);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", join(dir, "origin.git")], { env });
  git("remote", "add", "origin", join(dir, "origin.git"));
  git("push", "-q", "origin", "main");
  git("fetch", "-q", "origin");
  writeFileSync(join(bin, "gh"), STUB_GH);
  chmodSync(join(bin, "gh"), 0o755);
  const state = {
    repo: policy.board.repo,
    project: policy.board.number,
    issues: {},
    items: [],
    red: [],
  };
  const save = () => writeFileSync(join(bin, "state.json"), JSON.stringify(state));
  save();
  const node = (script, args) =>
    spawnSync(process.execPath, [join(repo, "tools", script), ...args], {
      cwd: repo,
      encoding: "utf8",
      env,
    });
  return {
    repo,
    prefix: policy.branchPrefix,
    git,
    /** Applies `edit` to the stub's state (re-read, so Status changes made by tools persist). */
    state(edit) {
      Object.assign(state, JSON.parse(readFileSync(join(bin, "state.json"), "utf8")));
      edit(state);
      save();
    },
    ticket: (...args) => node("ticket.mjs", args),
    /** `node <cwd>/tools/ticket.mjs <args>` in `cwd`, a worktree of the scratch repo. */
    ticketIn: (cwd, ...args) =>
      spawnSync(process.execPath, [join(cwd, "tools", "ticket.mjs"), ...args], {
        cwd,
        encoding: "utf8",
        env,
      }),
    evidence: (...args) => node("evidence.mjs", args),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function scratchIssue(n, overrides = {}) {
  return {
    number: n,
    title: `probe ${n}`,
    body: body(),
    state: "OPEN",
    url: `https://example.invalid/issues/${n}`,
    labels: [],
    author: { is_bot: false, login: "AlxBiermann" },
    ...overrides,
  };
}

describe("coverage --root in a scratch repo", () => {
  it("fails a missing criteria.json once the judge on origin/main knows it, not before", () => {
    for (const oldJudge of [false, true]) {
      const scratch = scratchRepo({ oldJudge });
      try {
        scratch.state((s) => (s.issues[7] = scratchIssue(7)));
        scratch.git("checkout", "-qb", `${scratch.prefix}7-probe`);
        scratch.git("add", "-A");
        scratch.git("commit", "-qm", "branch", "--allow-empty");
        for (const id of ["P1", "P2"]) {
          expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
        }
        const result = scratch.ticket("coverage");
        if (oldJudge) {
          expect(result.stdout).toContain(
            "coverage: proof criteria are not frozen; the judge on origin/main does not know criteria.json",
          );
          expect(result.status).toBe(0);
        } else {
          expect(result.stderr).toContain("#7 has no frozen proof criteria");
          expect(result.stderr).toContain("next: freeze them: node tools/ticket.mjs start 7");
          expect(result.status).toBe(1);
        }
      } finally {
        scratch.cleanup();
      }
    }
  });
});

describe("start and ship against a stub gh", () => {
  it("freezes on start, lists resumed commits, trusts only CI main-red, records changes", () => {
    const scratch = scratchRepo();
    const { git, ticket, prefix } = scratch;
    const criteriaFile = (n) =>
      join(scratch.repo, ".trellis", "evidence", String(n), "criteria.json");
    try {
      // A branch of #8 that exists only on origin, with two commits and no criteria.json.
      git("checkout", "-qb", `${prefix}8-old`);
      for (const name of ["one", "two"]) {
        writeFileSync(join(scratch.repo, `${name}.txt`), name);
        git("add", `${name}.txt`);
        git("commit", "-qm", `feat: ${name}`);
      }
      git("push", "-q", "origin", `${prefix}8-old`);
      git("checkout", "-q", "main");
      git("branch", "-qD", `${prefix}8-old`);
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.issues[8] = scratchIssue(8);
        s.items = [
          { number: 7, status: "Ready" },
          { number: 8, status: "In progress" },
        ];
      });

      const resumed = ticket("start", "8");
      expect(resumed.stderr).toBe("");
      expect(resumed.status).toBe(0);
      // The notice lists the branch as it was resumed, before start's freeze commit.
      expect(git("log", "-1", "--format=%s").trim()).toBe(
        "chore(evidence): #8 freeze proof criteria",
      );
      const log = git("log", "--format=%h %s", "origin/main..HEAD~1").trim().split("\n");
      expect(resumed.stdout).toContain(
        `branch: ${prefix}8-old\nresuming ${prefix}8-old: 2 commits not on main\n  ${log[0]}\n  ${log[1]}\ncriteria frozen now: `,
      );
      expect(resumed.stdout.indexOf("criteria frozen now")).toBeLessThan(
        resumed.stdout.indexOf("# probe 8"),
      );
      expect(log.map((line) => line.replace(/^\S+ /, ""))).toEqual(["feat: two", "feat: one"]);
      expect(JSON.parse(readFileSync(criteriaFile(8), "utf8")).hash).toBe(criteriaHash(body()));

      scratch.state((s) => (s.items[1].status = "Done"));
      const fresh = ticket("start", "7");
      expect(fresh.stderr).toBe("");
      expect(fresh.status).toBe(0);
      expect(fresh.stdout).not.toContain("resuming");
      expect(fresh.stdout).toContain("criteria frozen now: ");
      expect(git("log", "-1", "--format=%s").trim()).toBe(
        "chore(evidence): #7 freeze proof criteria",
      );
      expect(git("status", "--porcelain")).toBe("");
      const frozen = readFileSync(criteriaFile(7), "utf8");
      expect(JSON.parse(frozen)).toMatchObject({
        issue: 7,
        hash: criteriaHash(body()),
        changes: [],
      });

      // A self-labelled main-red issue blocks nothing and lifts nothing; a CI-filed one refuses.
      const red = scratchIssue(9, { labels: [{ name: "main-red" }] });
      scratch.state((s) => {
        s.issues[9] = red;
        s.items.push({ number: 9, status: "Backlog" });
        s.red = [red];
      });
      const again = ticket("start", "7");
      expect(again.status).toBe(0);
      expect(again.stdout).toContain(`resuming ${prefix}7-probe-7: 1 commit not on main`);
      expect(again.stdout).toContain("criteria frozen ");
      expect(readFileSync(criteriaFile(7), "utf8")).toBe(frozen);
      expect(ticket("start", "9").stderr).toContain('#9: status is "Backlog"');
      scratch.state((s) => {
        const ci = { is_bot: true, login: "app/github-actions" };
        s.issues[9].author = ci;
        s.red[0].author = ci;
      });
      // The CI-filed label lifts the Ready rule for #9 itself (WIP refuses it here, not its status),
      // once tickets beside #7 fill this repo's limit.
      const limit = loadPolicy(scratch.repo).wip.maxInProgress;
      const beside = Array.from({ length: limit - 1 }, (_, i) => 100 + i);
      scratch.state((s) => {
        for (const number of beside) {
          s.issues[number] = scratchIssue(number);
          s.items.push({ number, status: "In progress" });
        }
      });
      const lifted = ticket("start", "9");
      expect(lifted.stderr).not.toContain('status is "Backlog"');
      const held = [7, ...beside].map((number) => `#${number}`).join(", ");
      expect(lifted.stderr).toContain(`WIP limit ${limit} reached: ${held} in progress`);
      scratch.state((s) => {
        for (const number of beside) delete s.issues[number];
        s.items = s.items.filter((item) => !beside.includes(item.number));
      });
      const blocked = ticket("start", "7");
      expect(blocked.stderr).toContain("main is red (#9");
      expect(blocked.status).toBe(1);
      scratch.state((s) => (s.red = []));

      // ship: changed criteria refuse without the flag; with it the evidence commit records them.
      for (const id of ["P1", "P2"]) {
        expect(scratch.evidence("run", id, "probe", "--", "true").status).toBe(0);
      }
      const sharper = SECTIONS["Proof criteria"].replace("names", "links");
      scratch.state((s) => (s.issues[7].body = body({ "Proof criteria": sharper })));
      const refused = ticket("ship");
      expect(refused.stderr).toContain("the proof criteria of #7 changed after start");
      expect(refused.stderr).toContain('ship --criteria-changed "<reason>"');
      expect(refused.status).toBe(1);

      const reason = "P1 names the link check";
      const shipped = ticket("ship", "--criteria-changed", reason);
      expect(shipped.stdout).toContain(
        `ship: criteria change recorded in .trellis/evidence/7/criteria.json: ${reason}`,
      );
      // No pre-push hook in the scratch repo: ship runs the gate itself, which is red there.
      expect(shipped.stderr).toContain("ticket ship: gate is red");
      expect(git("show", "--name-only", "--format=%s", "HEAD")).toContain(
        "chore(evidence): #7\n\n.trellis/evidence/7/criteria.json\n",
      );
      const record = JSON.parse(readFileSync(criteriaFile(7), "utf8"));
      expect(record.changes).toEqual([
        {
          at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
          hash: criteriaHash(body({ "Proof criteria": sharper })),
          reason,
        },
      ]);
      const covered = ticket("coverage");
      expect(covered.stdout).toContain(
        `coverage: proof criteria are changed after start: ${reason}`,
      );
      expect(covered.status).toBe(0);

      // A frozen record deleted on the branch is never frozen again from the edited issue.
      git("rm", "-q", ".trellis/evidence/7/criteria.json");
      git("commit", "-qm", "chore: drop the frozen criteria");
      const refrozen = ticket("start", "7");
      expect(refrozen.stderr).toContain(
        ".trellis/evidence/7/criteria.json was frozen on this branch and deleted in",
      );
      expect(refrozen.stderr).toContain("restore it: git checkout ");
      expect(refrozen.status).toBe(1);
    } finally {
      scratch.cleanup();
    }
  });
});

describe("overlap against a stub gh", () => {
  it("next skips and start refuses an overlapping ticket; --allow-overlap starts it and comments", () => {
    const scratch = scratchRepo();
    const { git, ticket, prefix } = scratch;
    const scoped = (n, scope) => scratchIssue(n, { body: body({ Scope: scope }) });
    const world = () =>
      JSON.parse(readFileSync(join(scratch.repo, "..", "bin", "state.json"), "utf8"));
    try {
      scratch.state((s) => {
        s.issues[7] = scoped(7, "- `tools/ticket.mjs`");
        s.issues[8] = scoped(8, "- `docs/x.md`");
        s.issues[20] = scoped(20, "- `tools/**`");
        s.items = [
          { number: 7, status: "Ready" },
          { number: 8, status: "Ready" },
          { number: 20, status: "In review" },
        ];
        const pr = { number: 21, url: "https://example.invalid/pull/21" };
        s.prs = [{ ...pr, headRefName: `${prefix}20-x` }];
      });
      const conflict =
        "#20 (In review, https://example.invalid/pull/21) on `tools/ticket.mjs` ∩ `tools/**`";

      const next = ticket("next");
      expect(next.stderr).toBe("");
      expect(next.stdout).toBe(
        `skip #7 probe 7: Scope overlaps ${conflict}\n#8 probe 8\nstart: node tools/ticket.mjs start 8\n`,
      );

      const refused = ticket("start", "7");
      expect(refused.status).toBe(1);
      expect(refused.stderr).toBe(
        [
          "ticket start: #7's Scope overlaps work in flight:",
          `  ${conflict}`,
          'next: wait until those tickets merge (or are parked with block), or pick another ticket: node tools/ticket.mjs next; to start anyway: node tools/ticket.mjs start 7 --allow-overlap "<reason>"',
          "",
        ].join("\n"),
      );
      // A refusal changes nothing: no branch, no status, no comment.
      expect(git("branch", "--list", `${prefix}7-*`)).toBe("");
      expect(world().items[0].status).toBe("Ready");
      expect(world().comments ?? []).toEqual([]);
      // A reason of only whitespace is no reason.
      const blank = ticket("start", "7", "--allow-overlap", " \n\t ");
      expect(blank.status).toBe(1);
      expect(blank.stderr).toMatch(/^ticket start: --allow-overlap needs a value\n/);
      expect(world().items[0].status).toBe("Ready");

      const forced = ticket("start", "7", "--allow-overlap", " the owner wants\nboth today ");
      expect(forced.stderr).toBe("");
      expect(forced.status).toBe(0);
      const comment = [
        "Started with overlapping Scope: #20 `tools/ticket.mjs` ∩ `tools/**`",
        "Reason: the owner wants both today",
      ].join("\n");
      expect(forced.stdout).toContain(`${comment}\n`);
      expect(world().comments).toEqual([{ issue: 7, body: comment }]);
      expect(world().items[0].status).toBe("In progress");

      // #7 is in flight now: a Ready ticket on its files is skipped (shared against plain counts),
      // and with nothing left `next` refuses.
      scratch.state((s) => (s.issues[8] = scoped(8, "- `tools/ticket.mjs` shared: one row")));
      const none = ticket("next");
      expect(none.status).toBe(1);
      expect(none.stdout).toBe(
        `skip #8 probe 8: Scope overlaps #7 (In progress, no PR) on \`tools/ticket.mjs\` ∩ \`tools/ticket.mjs\`; ${conflict}\n`,
      );
      expect(none.stderr).toBe(
        [
          "ticket next: every Ready ticket with closed blockers overlaps work in flight (skipped: #8)",
          'next: wait until the tickets in flight named above merge, or start one anyway: node tools/ticket.mjs start <N> --allow-overlap "<reason>"',
          "",
        ].join("\n"),
      );
    } finally {
      scratch.cleanup();
    }
  });
});

describe("start --worktree against a stub gh", () => {
  it("adds <repo>-worktrees/<N> on the branch, resumes it, refuses what is not its own, and ship removes it", () => {
    const scratch = scratchRepo({ pnpm: true });
    const { git, ticket, prefix } = scratch;
    // A symlinked worktrees directory: git spells the worktree by its real path.
    const trees = join(realpathSync(dirname(scratch.repo)), "trees-real");
    mkdirSync(trees);
    symlinkSync(trees, join(dirname(scratch.repo), "repo-worktrees"));
    const dir = join(trees, "7");
    const branch = `${prefix}7-probe-7`;
    const inDir = (...args) => git("-C", dir, ...args);
    try {
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.issues[8] = scratchIssue(8);
        s.items = [
          { number: 7, status: "Ready" },
          { number: 8, status: "Ready" },
        ];
      });
      const added = ticket("start", "7", "--worktree");
      expect(added.stderr).toBe("");
      expect(added.status).toBe(0);
      expect(added.stdout).toContain(`start: adding the worktree ${dir}\n`);
      expect(added.stdout).toContain(`branch: ${prefix}7-probe-7\ncriteria frozen now: `);
      expect(added.stdout.trimEnd().split("\n").slice(-2)).toEqual([
        `worktree: ${dir}`,
        `next: cd ${dir} && <omp|claude>`,
      ]);
      expect(inDir("branch", "--show-current").trim()).toBe(`${prefix}7-probe-7`);
      expect(inDir("status", "--porcelain")).toBe("");
      expect(existsSync(join(dir, "node_modules"))).toBe(true);
      // The main checkout stays on main and clean.
      expect(git("branch", "--show-current").trim()).toBe("main");
      expect(git("status", "--porcelain")).toBe("");

      const resumed = ticket("start", "7", "--worktree");
      expect(resumed.status).toBe(0);
      expect(resumed.stdout).toContain(`start: resuming the worktree ${dir}\n`);
      expect(resumed.stdout).toContain(`resuming ${prefix}7-probe-7: 1 commit not on main`);

      const plain = ticket("start", "7");
      expect(plain.stderr).toContain(`ticket start: #7 has a worktree at ${dir}\n`);
      expect(plain.stderr).toContain(
        `next: continue there (cd ${dir}), or remove it: git worktree remove ${dir}`,
      );
      expect(plain.status).toBe(1);

      mkdirSync(join(trees, "8"));
      const foreign = ticket("start", "8", "--worktree");
      expect(foreign.stderr).toContain(
        `ticket start: ${join(trees, "8")} exists and is not a worktree of this repository\n`,
      );
      expect(foreign.status).toBe(1);
      expect(git("worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);

      // After the merge, ship in the worktree marks #7 Done and removes it; a locked one is kept.
      const pr = "https://example.invalid/pull/70";
      scratch.state((s) => {
        s.issues[7].state = "CLOSED";
        s.merged = { [branch]: [{ number: 70, url: pr }] };
      });
      git("worktree", "lock", "--reason", "in use", dir);
      const kept = scratch.ticketIn(dir, "ship");
      expect(kept.status).toBe(0);
      expect(kept.stdout).toContain(
        `merged: ${pr}\nworktree kept: ${dir}: fatal: cannot remove a locked working tree, lock reason: in use`,
      );
      expect(kept.stdout).toContain(`git -C ${realpathSync(scratch.repo)} worktree remove ${dir}`);
      expect(inDir("branch", "--show-current").trim()).toBe(branch);
      git("worktree", "unlock", dir);
      const removed = scratch.ticketIn(dir, "ship");
      expect(removed.stderr).toBe("");
      expect(removed.status).toBe(0);
      expect(removed.stdout).toContain(
        `merged: ${pr}\nworktree removed: ${dir} (branch ${branch} deleted)\n`,
      );
      expect(existsSync(dir)).toBe(false);
      expect(git("branch", "--format=%(refname:short)").trim()).toBe("main");
      expect(git("status", "--porcelain")).toBe("");
      scratch.state((s) => expect(s.items.find((i) => i.number === 7).status).toBe("Done"));
    } finally {
      scratch.cleanup();
    }
  });
});

describe("identity section", () => {
  const autoMerge = { enabled: true, mode: "native", method: "squash" };
  const app = {
    kind: "app",
    login: "trellis-ai-workflow-agent[bot]",
    appId: 5830059,
    id: 358649588,
    email: "358649588+trellis-ai-workflow-agent[bot]@users.noreply.github.com",
  };

  it("an auto-merge PR as the App: the App pushed, opened and arms it, and authors the squash", () => {
    const text = renderIdentitySection({
      facts: app,
      hits: [],
      autoMerge,
      codeOwner: "AlxBiermann",
    });
    expect(text).toBe(
      [
        "## Identity",
        "",
        "- Pushed and opened by `trellis-ai-workflow-agent[bot]` (GitHub App 5830059).",
        "- Auto-merge: armed by `trellis-ai-workflow-agent[bot]` once the `protected-paths` check passes and the ruleset on `main` matches `.github/ruleset-main.json`, otherwise not armed and this PR waits for the code owner `@AlxBiermann`; the squash commit is authored by `358649588+trellis-ai-workflow-agent[bot]@users.noreply.github.com`.",
        "- Project board: updated with the ambient `gh` login (an App cannot use a user-owned Project).",
        "",
      ].join("\n"),
    );
    const poll = renderIdentitySection({
      facts: app,
      hits: [],
      autoMerge: { ...autoMerge, mode: "poll" },
      codeOwner: "AlxBiermann",
    });
    expect(poll).toContain("- Auto-merge: merged by `trellis-ai-workflow-agent[bot]` once");
  });

  it("a human-merge PR as the App waits for an approval and a merge by the code owner", () => {
    const hits = [{ file: "tools/x.mjs", pattern: "tools/**" }];
    const text = renderIdentitySection({ facts: app, hits, autoMerge, codeOwner: "AlxBiermann" });
    expect(text).toContain(
      "- Pushed and opened by `trellis-ai-workflow-agent[bot]` (GitHub App 5830059).\n",
    );
    expect(text).toContain(
      "- Auto-merge: not armed: this PR waits for an approval and a merge by the code owner `@AlxBiermann` (it changes protected paths or paths outside agentPaths).\n",
    );
    expect(text).not.toContain("armed by");
    const disabled = { ...autoMerge, enabled: false };
    expect(
      renderIdentitySection({
        facts: app,
        hits: [],
        autoMerge: disabled,
        codeOwner: "AlxBiermann",
      }),
    ).toContain("merge by the code owner `@AlxBiermann` (autoMerge.enabled is false).");
  });

  it("the shared login: named with its reason, no App, no board line", () => {
    const facts = { kind: "shared", reason: 'identity.agent is "shared" in .trellis/policy.json' };
    expect(renderIdentitySection({ facts, hits: [], autoMerge, codeOwner: undefined })).toBe(
      [
        "## Identity",
        "",
        '- Pushed and opened by the shared login (identity.agent is "shared" in .trellis/policy.json).',
        "- Auto-merge: armed by the shared login once the `protected-paths` check passes and the ruleset on `main` matches `.github/ruleset-main.json`, otherwise not armed and this PR waits for a human; the squash commit gets GitHub's default author.",
        "",
      ].join("\n"),
    );
  });

  it("replaces the identity section of an earlier ship and keeps hand-added sections", () => {
    const facts = {
      kind: "shared",
      reason: 'TRELLIS_IDENTITY=shared overrides identity.agent "app"',
    };
    const section = renderIdentitySection({ facts, hits: [], autoMerge, codeOwner: "AlxBiermann" });
    const generated = `${prBody(3, "| id |\n", []).trimEnd()}\n\n${section}`;
    const earlier = `${prBody(3, "| id |\n", []).trimEnd()}\n\n${renderIdentitySection({ facts: app, hits: [], autoMerge, codeOwner: "AlxBiermann" })}\n## Notes\n\nkept\n`;
    const merged = mergePrBody(earlier, generated);
    expect(merged.match(/^## Identity$/gm)).toHaveLength(1);
    expect(merged).toContain("TRELLIS_IDENTITY=shared overrides");
    expect(merged).not.toContain("GitHub App 5830059");
    expect(merged.endsWith("## Notes\n\nkept\n")).toBe(true);
  });
});

describe("start identity against a stub gh", () => {
  it("prints the shared line, refuses a bad override and an App without config, rolls back", () => {
    const scratch = scratchRepo();
    const ticketWith = (extra, ...args) =>
      spawnSync(process.execPath, [join(scratch.repo, "tools", "ticket.mjs"), ...args], {
        cwd: scratch.repo,
        encoding: "utf8",
        env: {
          PATH: `${join(scratch.repo, "..", "bin")}${delimiter}${process.env.PATH}`,
          HOME: process.env.HOME,
          NO_COLOR: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_CONFIG_NOSYSTEM: "1",
          TRELLIS_APP_CONFIG: "/nonexistent/agent-app.json",
          ...extra,
        },
      });
    try {
      scratch.state((s) => {
        s.issues[7] = scratchIssue(7);
        s.items = [{ number: 7, status: "Ready" }];
      });
      const shared = scratch.ticket("start", "7");
      expect(shared.stderr).toBe("");
      expect(shared.stdout.split("\n")[0]).toBe(
        'start: acting as the shared login (identity.agent is "shared" in .trellis/policy.json)',
      );
      expect(shared.status).toBe(0);

      const bad = ticketWith({ TRELLIS_IDENTITY: "bot" }, "start", "7");
      expect(bad.stderr).toContain('TRELLIS_IDENTITY="bot" is not a valid override');
      expect(bad.status).toBe(1);

      const policyFile = join(scratch.repo, ".trellis", "policy.json");
      const policy = JSON.parse(readFileSync(policyFile, "utf8"));
      writeFileSync(policyFile, JSON.stringify({ ...policy, identity: { agent: "app" } }));
      scratch.git("commit", "-qam", "chore: act as the App");
      const app = ticketWith({}, "start", "7");
      expect(app.stdout).toBe("");
      expect(app.stderr).toContain(
        'ticket start: identity.agent is "app", but there is no App config at /nonexistent/agent-app.json',
      );
      expect(app.stderr).toContain("roll back for this invocation with TRELLIS_IDENTITY=shared");
      expect(app.status).toBe(1);

      const rollback = ticketWith({ TRELLIS_IDENTITY: "shared" }, "start", "7");
      expect(rollback.stderr).toBe("");
      expect(rollback.stdout.split("\n")[0]).toBe(
        'start: acting as the shared login (TRELLIS_IDENTITY=shared overrides identity.agent "app")',
      );
      expect(rollback.status).toBe(0);

      // coverage keeps the ambient credentials: no App config needed.
      const coverage = ticketWith({}, "coverage");
      expect(coverage.stderr).not.toContain("App config");
      expect(coverage.stderr).toContain("no evidence for P1, P2 of #7");
    } finally {
      scratch.cleanup();
    }
  });
});
