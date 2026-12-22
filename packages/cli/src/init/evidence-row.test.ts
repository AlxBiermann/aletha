import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseGateConfig } from "@aletha/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runGate } from "../gate/index.ts";
import { consumerFixture } from "../testing/index.ts";

const { BIN, ENV, GATE, TICKET_BRANCH } = consumerFixture;
const { capture, checkouts, commit, consumerRepo, edit, git, headOf, run } = consumerFixture;
const LEVEL = resolve(import.meta.dirname, "../../../../fixtures/level/repo");
const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-evidence-row-")));
const SPAWNS = { timeout: 120_000 };

let set = "";
beforeAll(() => {
  set = consumerRepo(join(SCRATCH, "set-up"), LEVEL);
  edit(set, "src/main.rs", (text) => `${text}\n`);
  commit(set, "feat: count");
}, 120_000);
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The step of the workflow `init` wrote that names the head branch in `pr/`, run as it stands. */
function nameBranch(pr: string, ref: string, sha: string): void {
  const workflow = readFileSync(join(set, ".github/workflows/aletha.yml"), "utf8");
  const step = /- name: Name the head branch in pr\/[^]*?\n {8}run: (.+)\n/.exec(workflow)?.[1];
  if (step === undefined) throw new Error("the workflow names no head branch");
  run(pr, "/usr/bin/env", [`HEAD_REF=${ref}`, `HEAD_SHA=${sha}`, "bash", "-ec", step]);
}

/**
 * The `evidence` row of the default branch's gate over the head of `set`, in checkouts made as the
 * workflow makes them, its head on a branch named `ref`.
 */
async function judged(ref: string) {
  const { base, pr } = checkouts(set, mkdtempSync(join(SCRATCH, "judge-")));
  nameBranch(pr, ref, headOf(set));
  const results = join(base, "..", "results.json");
  const only = ["evidence"];
  const { report, green } = await runGate(GATE, {
    cwd: base,
    root: pr,
    env: ENV,
    cliEntry: BIN,
    only,
    results,
  });
  return { report, green };
}

describe("the evidence row `aletha init` plans", SPAWNS, () => {
  it("asks for evidence on a ticket branch, in the stop gate and in the judge's checkout", async () => {
    const config = parseGateConfig(JSON.parse(readFileSync(join(set, GATE), "utf8")));
    expect(config.checks.at(-1)).toMatchObject({ use: "aletha/evidence", group: "evidence" });
    const missing = ".aletha/evidence/7/evidence.json is missing";
    const stop = await runGate(GATE, {
      cwd: set,
      env: ENV,
      cliEntry: BIN,
      only: ["evidence"],
      changed: true,
    });
    expect(stop).toMatchObject({ green: false, red: ["evidence"] });
    expect(stop.report).toContain(missing);
    const pull = await judged(TICKET_BRANCH);
    expect(pull.green).toBe(false);
    expect(pull.report).toContain(missing);
    expect(pull.report).toContain("evidence run <P-id>");
  });

  it("passes outside a ticket branch with its reason, and fails a stale bundle on one", async () => {
    // The gate shows a green row without its line, so the reason is read from the command.
    git(set, "switch", "-q", "-c", "someone/readme");
    expect(consumerFixture.aletha(set, "evidence", "check")).toMatch(
      /^evidence ok: branch "someone\/readme" is not /,
    );
    expect(await judged("someone/readme")).toMatchObject({ green: true });
    git(set, "switch", "-q", TICKET_BRANCH);
    capture(set);
    expect(await judged(TICKET_BRANCH)).toMatchObject({ green: true });
    edit(set, "src/main.rs", (text) => `${text}// later\n`);
    commit(set, "feat: more");
    const stale = await judged(TICKET_BRANCH);
    expect(stale.green).toBe(false);
    expect(stale.report).toContain("stale");
  });
});
