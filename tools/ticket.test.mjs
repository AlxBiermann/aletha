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
});
