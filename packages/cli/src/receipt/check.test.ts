import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalJson } from "@aletha/core";
import type { DelosBundle } from "@aletha/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { branchChangeKey } from "../evidence/index.ts";
import { initScratchGit, runCli } from "../testing/index.ts";

// `aletha receipt check` on throwaway repositories: `main` (also `refs/remotes/origin/main`) pins
// a fresh Ed25519 key and the policy, the ticket branch `agent/7-probe` changes a file and holds a
// receipt signed with that key over the branch's change key. No private key is stored anywhere.

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const REPO = "acme/widget";
const ID = "bel_01KB7R2M9Q4V6X8Z0A2C4E6G8J";
const REPORT = `https://delos.example/bundles/${ID}`;
const RECEIPT = ".delos/receipts/7.json";
const BUNDLE = ".delos/receipts/7.bundle.json";

// Inherited GIT_* variables would point git at this repo, GITHUB_* ones name this repo's CI run,
// the evidence marker would pass every check and the judge would replace each temp repo's policy.
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(GIT|GITHUB|ALETHA)_/.test(key)),
  ),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "aletha-test",
  GIT_AUTHOR_EMAIL: "aletha-test@example.invalid",
  GIT_COMMITTER_NAME: "aletha-test",
  GIT_COMMITTER_EMAIL: "aletha-test@example.invalid",
};

const dirs: string[] = [];
beforeEach(() => {
  // `branchChangeKey` runs git in this process: the same clean environment as the CLI's.
  for (const key of Object.keys(process.env)) {
    if (/^(GIT|GITHUB|ALETHA)_/.test(key)) vi.stubEnv(key, undefined);
  }
  for (const [key, value] of Object.entries(ENV)) {
    if (key.startsWith("GIT_")) vi.stubEnv(key, value);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

function write(root: string, path: string, content: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
}

/** This repo's policy for `repo` with the prefix `agent/`, and `protectedPaths` when given. */
function policy(repo: string, protectedPaths?: string[]): string {
  const own = JSON.parse(readFileSync(join(REPO_ROOT, ".aletha/policy.json"), "utf8")) as {
    board: object;
    protectedPaths: string[];
  };
  const paths = protectedPaths ?? own.protectedPaths;
  const board = { ...own.board, repo };
  return JSON.stringify({ ...own, board, branchPrefix: "agent/", protectedPaths: paths });
}

/** Commits `text` as the policy on `main`, moves `refs/remotes/origin/main` there, back on the branch. */
function commitBasePolicy(root: string, text: string): void {
  git(root, "switch", "-q", "main");
  write(root, ".aletha/policy.json", text);
  git(root, "commit", "-qam", "base policy");
  git(root, "update-ref", "refs/remotes/origin/main", "main");
  git(root, "switch", "-q", "agent/7-probe");
}

function publicPem(key: KeyObject): string {
  return key.export({ type: "spki", format: "pem" }).toString();
}

interface Probe {
  readonly root: string;
  readonly privateKey: KeyObject;
}

/**
 * `main` with the policy, a source file and the public key `local:probe`, as `origin/main` too;
 * then `agent/7-probe` with an edit of that file, committed.
 */
function probeRepo(): Probe {
  const root = mkdtempSync(join(tmpdir(), "aletha-receipt-check-"));
  dirs.push(root);
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  write(root, ".aletha/policy.json", policy(REPO));
  write(root, "src/app.js", "export const answer = 41;\n");
  write(root, ".delos/keys/local/probe.pub", publicPem(publicKey));
  initScratchGit({ cwd: root, env: ENV, quiet: true, branch: "main" });
  git(root, "add", "-A");
  git(root, "commit", "-q", "-m", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "main");
  git(root, "switch", "-q", "-c", "agent/7-probe");
  write(root, "src/app.js", "export const answer = 42;\n");
  git(root, "commit", "-qam", "change");
  return { root, privateKey };
}

/** A bundle of a passing container run of #7 in `REPO` over the branch's change key now. */
function bundleOf(root: string): Omit<DelosBundle, "signature"> {
  return {
    schema: 1,
    id: ID,
    repo: REPO,
    commit: "3a7f19c0d2e4b6a8c1e3f5a7b9d0c2e4f6a8b0c1",
    changeHash: branchChangeKey(root),
    issue: 7,
    pr: null,
    featureMap: null,
    run: {
      id: "run_01KB7R1Z3N5P7R9T1V3X5Z7B9D",
      backend: "docker",
      isolation: "container",
      region: "local",
      readyMs: 1830,
    },
    verdict: { reviewer: "approve", proofs: "pass", gate: "green" },
    files: [{ path: "evidence.json", role: "aletha-evidence", sha256: "0".repeat(64), bytes: 2 }],
    createdAt: "2026-12-01T21:14:03Z",
  };
}

/** Signs a receipt of #7 with `privateKey` as `keyId` and writes it and its bundle to the tree. */
function writeReceipt({ root, privateKey }: Probe, keyId = "local:probe"): void {
  const unsigned = bundleOf(root);
  const alg = "ed25519" as const;
  const signed = canonicalJson({ ...unsigned, signature: { alg, keyId } });
  const value = sign(null, Buffer.from(signed, "utf8"), privateKey).toString("base64");
  const signature = { alg, keyId, value };
  const bundle: DelosBundle = { ...unsigned, signature };
  const receipt = {
    schema: 1,
    bundleId: ID,
    bundleSha256: createHash("sha256").update(canonicalJson(bundle)).digest("hex"),
    signature,
    changeHash: bundle.changeHash,
    isolation: bundle.run.isolation,
    reportUrl: REPORT,
  };
  write(root, BUNDLE, JSON.stringify(bundle, null, 2));
  write(root, RECEIPT, JSON.stringify(receipt, null, 2));
}

function check(root: string, args: string[] = [], env: NodeJS.ProcessEnv = ENV) {
  const result = runCli(["receipt", "check", ...args], { cwd: root, env });
  return { code: result.status, out: result.output };
}

/** Asserts exit 1 and one line that matches `line`. */
function expectRed(result: { code: number; out: string }, line: RegExp): void {
  expect(result.code).toBe(1);
  expect(result.out).toMatch(line);
  expect(result.out.trimEnd()).not.toContain("\n");
}

describe("receipt check", () => {
  it("passes a current receipt signed with a key pinned on the base ref", () => {
    const probe = probeRepo();
    writeReceipt(probe);
    expect(check(probe.root)).toEqual({
      code: 0,
      out: `receipt ok: ${ID} for #7, locally signed (local:probe), isolation container; unsigned link ${REPORT}\n`,
    });
    expect(check(probe.root, ["--min-isolation", "container"]).code).toBe(0);
  });

  it("refuses a key that only the branch brings, never reading keys from the work tree", () => {
    const probe = probeRepo();
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    write(probe.root, ".delos/keys/local/branch.pub", publicPem(publicKey));
    git(probe.root, "add", "-A");
    git(probe.root, "commit", "-qm", "own key");
    writeReceipt({ root: probe.root, privateKey }, "local:branch");
    expectRed(
      check(probe.root),
      /^receipt key-missing: refs\/remotes\/origin\/main has no \.delos\/keys\/local\/branch\.pub; fix: /,
    );
  });

  it("refuses a receipt the branch changed after, also by an uncommitted edit", () => {
    const probe = probeRepo();
    writeReceipt(probe);
    write(probe.root, "src/app.js", "export const answer = 43;\n");
    expectRed(check(probe.root), /^receipt stale: /);
  });

  it("refuses a bundle of another repository than CI's, and judges repo by the base ref's policy", () => {
    const probe = probeRepo();
    writeReceipt(probe);
    const ci = { ...ENV, GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "acme/other" };
    expectRed(
      check(probe.root, [], ci),
      /^receipt repo: the bundle is for acme\/widget, not acme\/other;/,
    );
    expect(check(probe.root, [], { ...ci, GITHUB_REPOSITORY: "ACME/Widget" }).code).toBe(0);
    // The base ref's policy names another repository; the branch's own policy is not read.
    commitBasePolicy(probe.root, policy("acme/other"));
    expectRed(check(probe.root), /^receipt repo: /);
  });

  it("refuses an oversize or irregular receipt without reading it", () => {
    const probe = probeRepo();
    writeReceipt(probe);
    const receipt = readFileSync(join(probe.root, RECEIPT), "utf8");
    write(probe.root, RECEIPT, receipt + " ".repeat(16_384));
    expectRed(
      check(probe.root),
      /^receipt receipt-invalid: \.delos\/receipts\/7\.json is larger than 16384 bytes;/,
    );
    rmSync(join(probe.root, RECEIPT));
    symlinkSync(join(probe.root, BUNDLE), join(probe.root, RECEIPT));
    expectRed(
      check(probe.root),
      /^receipt receipt-invalid: \.delos\/receipts\/7\.json is not a regular file;/,
    );
  });

  it("refuses a run below --min-isolation and an unknown level", () => {
    const probe = probeRepo();
    writeReceipt(probe);
    expectRed(
      check(probe.root, ["--min-isolation", "microvm"]),
      /^receipt isolation: the run's isolation container is below microvm;/,
    );
    expect(check(probe.root, ["--min-isolation", "vm"]).code).toBe(1);
  });

  it("passes off a ticket branch and inside a proof run, and refuses a missing base ref", () => {
    const probe = probeRepo();
    expectRed(
      check(probe.root),
      /^receipt receipt-missing: \.delos\/receipts\/7\.json is missing;/,
    );
    expect(check(probe.root, [], { ...ENV, ALETHA_EVIDENCE_RUN: "1" })).toEqual({
      code: 0,
      out: "receipt ok: inside an evidence run\n",
    });
    git(probe.root, "update-ref", "-d", "refs/remotes/origin/main");
    expectRed(check(probe.root), /^receipt base-missing: .*; fix: `git fetch origin main`$/m);
    git(probe.root, "switch", "-q", "main");
    expect(check(probe.root)).toEqual({
      code: 0,
      out: 'receipt ok: branch "main" is not agent/<N>-…\n',
    });
  });

  it("judges the tree it runs in, also under an inherited GIT_DIR naming another repository", () => {
    const probe = probeRepo();
    const other = probeRepo();
    git(other.root, "switch", "-q", "main");
    const hook = { ...ENV, GIT_DIR: join(other.root, ".git"), GIT_WORK_TREE: other.root };
    expectRed(
      check(probe.root, [], hook),
      /^receipt receipt-missing: \.delos\/receipts\/7\.json is missing;/,
    );
    writeReceipt(probe);
    expect(check(probe.root, [], hook).code).toBe(0);
  });

  describe("when the keys are not protected", () => {
    const refusal =
      'receipt check: .delos/keys/** is not a protected path in .aletha/policy.json on refs/remotes/origin/main. Fix: add ".delos/keys/**" to protectedPaths and merge it\n';

    /** Exit 1 with `refusal` alone, on stderr as every `receipt check:` refusal. */
    function expectRefused(root: string): void {
      const result = runCli(["receipt", "check"], { cwd: root, env: ENV });
      expect({ status: result.status, stdout: result.stdout, stderr: result.stderr }).toEqual({
        status: 1,
        stdout: "",
        stderr: refusal,
      });
    }

    it("keys are not protected on the base ref: refused with the fix, even when the branch adds the pattern", () => {
      const probe = probeRepo();
      writeReceipt(probe);
      commitBasePolicy(probe.root, policy(REPO, ["tools/**", ".delos/keys/local/probe.pub"]));
      expectRefused(probe.root);
      // The branch's own policy is not read: it cannot add the pattern and pass.
      write(probe.root, ".aletha/policy.json", policy(REPO, ["tools/**", ".delos/keys/**"]));
      expectRefused(probe.root);
    });

    it("keys are not protected unless a pattern covers every key, matched ignoring case", () => {
      const probe = probeRepo();
      for (const pattern of [".delos/keys/*/*.pub", ".DELOS/**", "**"]) {
        commitBasePolicy(probe.root, policy(REPO, [pattern]));
        writeReceipt(probe);
        expect(check(probe.root).code).toBe(0);
      }
      commitBasePolicy(probe.root, policy(REPO, [".delos/receipts/**"]));
      expectRefused(probe.root);
    });
  });
});
