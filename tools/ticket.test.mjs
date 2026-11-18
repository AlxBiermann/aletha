import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  lintTicketBody,
  parseBlockers,
  parsePorcelainZ,
  parseRelated,
  parseTicketFile,
  proofIds,
  relatedStatusLines,
  renderPrBody,
  shipPlan,
  shipProtectedHits,
  slug,
} from "./ticket.mjs";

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
  const human = { path: "human", disarm: true, arm: false, status: "In review" };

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
    expect(plan).toEqual({ path: "await-check", disarm: false, arm: false, status: "In review" });
  });

  it("no hits and a successful protected-paths check arm auto-merge", () => {
    const plan = shipPlan({ hits: [], autoMerge: native, protectedCheck: "success", armed: false });
    expect(plan).toEqual({ path: "merge", disarm: false, arm: true, status: "In review" });
    const poll = { enabled: true, mode: "poll" };
    expect(
      shipPlan({ hits: [], autoMerge: poll, protectedCheck: "success", armed: false }),
    ).toEqual({ path: "merge", disarm: false, arm: false, status: "In review" });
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
      expect(result.stdout).toBe("coverage: not an agent/<N>-… branch, nothing to check\n");
      expect(result.status).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("checks the bundle of the root's agent/<N>-… branch against issue N", () => {
    const dir = mkdtempSync(join(tmpdir(), "trellis-coverage-"));
    try {
      execFileSync("git", ["init", "-q", "-b", "agent/7-probe"], { cwd: dir });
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
