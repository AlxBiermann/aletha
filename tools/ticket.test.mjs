import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  Refusal,
  blockTicket,
  checksState,
  lintTicketBody,
  mergePrBody,
  newTicket,
  parseBlockers,
  parsePorcelainZ,
  parseRelated,
  parseTicketFile,
  prTitle,
  proofIds,
  relatedStatusLines,
  renderPrBody,
  shipPlan,
  shipProtectedHits,
  shipRunsGate,
  slug,
  startStatusDecision,
  watchVerdict,
} from "./ticket.mjs";
import { loadPolicy } from "./lib/policy.mjs";

const SECTIONS = {
  Goal: "Add a README that points to the PRD.",
  "Proof criteria": [
    "- [ ] **P1** `README.md` names `AGENTS.md` and `docs/prd.md`",
    "- [x] **P2** `pnpm gate --only format` is green",
  ].join("\n"),
  Scope: "`README.md`",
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

describe("renderPrBody", () => {
  it("closes the issue and lists protected paths", () => {
    const text = renderPrBody(3, "| id |\n", [{ file: "tools/x.mjs", pattern: "tools/**" }]);
    expect(text.startsWith("Closes #3\n")).toBe(true);
    expect(text).toContain("## Evidence\n\n| id |\n");
    expect(text).toContain("## Protected paths\n\n- `tools/x.mjs` ← `tools/**`\n");
    expect(renderPrBody(3, "", [])).toContain("## Protected paths\n\nnone\n");
  });

  it("renders the review section with reviewer, verdict and findings", () => {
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
    const text = renderPrBody(3, "", [], review);
    expect(text).toContain(
      [
        "## Review",
        "",
        "Reviewer: `omp task/reviewer`. Verdict: **approve**.",
        "",
        "| severity | where | finding | resolution |",
        "| --- | --- | --- | --- |",
        "| major | `tools/x.mjs:4` | `a\\|b` | `fixed` |",
        "| minor | `` a`b.mjs:1 `` | `fixes #12` | `ticket:#9` |",
        "| nit | `docs/a.md` | `typo` | – |",
        "",
        "## Protected paths",
      ].join("\n"),
    );
    expect(text.indexOf("## Evidence")).toBeLessThan(text.indexOf("## Review"));
    expect(renderPrBody(3, "", [], { ...review, findings: [] })).toContain(
      "Verdict: **approve**.\n\nNo findings.\n",
    );
    expect(renderPrBody(3, "", [])).toContain("## Review\n\nNo review recorded");
  });
});

describe("ship plan", () => {
  const native = { enabled: true, mode: "native" };
  const hit = { file: "tools/x.mjs", pattern: "tools/**" };
  const human = {
    path: "human",
    disarm: true,
    arm: false,
    wait: "required",
    status: "In review",
  };

  it("protected hits take the human path with a disarm step", () => {
    const plan = shipPlan({ hits: [hit], autoMerge: native, protectedCheck: null, armed: false });
    expect(plan).toEqual(human);
  });

  it("no local hits but a failed protected-paths check take the human path", () => {
    for (const protectedCheck of ["failure", "cancelled", "timed_out"]) {
      const plan = shipPlan({ hits: [], autoMerge: native, protectedCheck, armed: false });
      expect(plan).toEqual(human);
    }
  });

  it("a refusal after arming disarms and sets the status back to In progress", () => {
    const inputs = { hits: [], autoMerge: native, protectedCheck: "success", refused: true };
    expect(shipPlan({ ...inputs, armed: true })).toEqual({
      path: "refuse",
      disarm: true,
      arm: false,
      wait: null,
      status: "In progress",
    });
    expect(shipPlan({ ...inputs, armed: false })).toMatchObject({
      disarm: false,
      status: "In progress",
    });
  });

  it("autoMerge.enabled=false takes the human path", () => {
    const autoMerge = { enabled: false, mode: "native" };
    const plan = shipPlan({ hits: [], autoMerge, protectedCheck: "success", armed: false });
    expect(plan).toEqual(human);
  });

  it("no hits wait for the protected-paths check before arming", () => {
    const plan = shipPlan({ hits: [], autoMerge: native, protectedCheck: null, armed: false });
    expect(plan).toEqual({
      path: "await-check",
      disarm: false,
      arm: false,
      wait: null,
      status: "In review",
    });
  });

  it("no hits and a successful protected-paths check arm auto-merge and wait for all checks", () => {
    const plan = shipPlan({ hits: [], autoMerge: native, protectedCheck: "success", armed: false });
    expect(plan).toEqual({
      path: "merge",
      disarm: false,
      arm: true,
      wait: "all",
      status: "In review",
    });
    const poll = { enabled: true, mode: "poll" };
    expect(
      shipPlan({ hits: [], autoMerge: poll, protectedCheck: "success", armed: false }),
    ).toMatchObject({ path: "merge", arm: false, wait: "all" });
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
  const generated = renderPrBody(3, "| id |\n", []);

  it("a body without extra sections renders exactly like renderPrBody", () => {
    expect(mergePrBody(null, generated)).toBe(generated);
    expect(mergePrBody(renderPrBody(3, "| old |\n", []), generated)).toBe(generated);
  });

  it("keeps a hand-added Notes section after the generated sections", () => {
    const old = `${renderPrBody(3, "| old |\n", [])}\n## Notes\n\nCloses #44\n\n- token note\n`;
    const merged = mergePrBody(old, generated);
    expect(merged).toBe(`${generated.trimEnd()}\n\n## Notes\n\nCloses #44\n\n- token note\n`);
    expect(merged.indexOf("## Protected paths")).toBeLessThan(merged.indexOf("## Notes"));
  });

  it("replaces old Evidence, Review and Protected paths sections instead of duplicating them", () => {
    const stale = renderPrBody(3, "| stale |\n", [{ file: "a", pattern: "a" }]);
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

describe("ship protected hits from base policy and head policy", () => {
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
      const full = coverage(["--root", dir], stubbed);
      expect(full.stderr).toBe("");
      expect(full.stdout).toBe("coverage: P1, P2 captured for #7\n");
      expect(full.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
