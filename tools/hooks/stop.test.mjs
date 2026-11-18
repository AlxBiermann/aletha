import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { POLICY_FILE } from "../lib/policy.mjs";
import { ROOT } from "../lib/sh.mjs";
import { decide } from "./stop.mjs";

// Every case decides before the gate would run: off a ticket branch, on a ticket branch with a
// `blocked-<N>` marker, or with a policy that cannot be read.
describe("decide with the branch prefix from the policy", () => {
  let root;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
    root = undefined;
  });

  /** A repo on `branch` holding this repo's policy with `edit` applied. */
  function probe(branch, edit) {
    root = mkdtempSync(join(tmpdir(), "trellis-stop-"));
    execFileSync("git", ["init", "-q", "-b", branch], { cwd: root });
    const policy = JSON.parse(readFileSync(join(ROOT, POLICY_FILE), "utf8"));
    edit(policy);
    mkdirSync(join(root, ".trellis", ".cache"), { recursive: true });
    writeFileSync(join(root, POLICY_FILE), JSON.stringify(policy));
    return root;
  }

  it("lets a session end on a branch outside the prefix", () => {
    probe("agent/12-x", (p) => (p.branchPrefix = "bot/"));
    expect(decide({ root, env: {} })).toEqual({ block: false });
  });

  it("treats <prefix><N>-… as a ticket branch: the blocked-<N> marker of N lets it end", () => {
    probe("bot/12-x", (p) => (p.branchPrefix = "bot/"));
    writeFileSync(join(root, ".trellis", ".cache", "blocked-12"), "");
    expect(decide({ root, env: {} })).toEqual({ block: false });
  });

  it("blocks with the policy error when the policy cannot be read, on any branch", () => {
    for (const branch of ["main", "bot/12-x"]) {
      probe(branch, (p) => delete p.branchPrefix);
      const verdict = decide({ root, env: {} });
      expect(verdict.block).toBe(true);
      expect(verdict.reason).toContain('.trellis/policy.json: "branchPrefix" is missing');
      // ship and block read the same policy: the reason must not send the agent there.
      expect(verdict.reason).not.toContain("ticket.mjs");
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("lets go after two identical policy failures in a row (loop guard)", () => {
    probe("main", (p) => delete p.branchPrefix);
    expect(decide({ root, env: {}, stopHookActive: true }).block).toBe(true);
    expect(decide({ root, env: {}, stopHookActive: true })).toEqual({ block: false });
  });
});
