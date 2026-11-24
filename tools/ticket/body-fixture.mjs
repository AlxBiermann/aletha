// Test data shared by the ticket tools' tests: an agent-ready ticket body.

/** The sections of an agent-ready ticket body, by heading. */
export const SECTIONS = {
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

/** A ticket body of `SECTIONS` with `overrides` (a null value drops the section). */
export function body(overrides = {}) {
  return Object.entries({ ...SECTIONS, ...overrides })
    .filter(([, text]) => text !== null)
    .map(([name, text]) => `## ${name}\n\n${text}\n`)
    .join("\n");
}
