import { describe, expect, it } from "vitest";
import {
  lintTicketBody,
  parseBlockers,
  parsePorcelainZ,
  parseTicketFile,
  proofIds,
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
