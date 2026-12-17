import { chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit } from "../../../fixtures/git/scratch.ts";
import { run } from "../../lib/sh.mjs";
import {
  SECRET_PATTERNS,
  check,
  findSecrets,
  findSecretsInBytes,
  formatFinding,
} from "./secrets.mjs";

// Secret-shaped strings are built at run time, so this file holds none the scan would find.
const rep = (chars, n) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const alnum = (n) => rep("aB3dE6gH9k", n);
const upper = (n) => rep("QWERTY2345", n);
const jwt = () => [alnum(36), alnum(300), `${alnum(80)}-_`].join(".");
const SAMPLES = {
  "GitHub token": ["ghp", "gho", "ghu", "ghr"].map((p) => `${p}_${alnum(36)}`),
  "GitHub installation token": [`ghs_${alnum(36)}`, `ghs_123456_${jwt()}`],
  "GitHub fine-grained token": [`github_pat_${alnum(22)}_${alnum(59)}`],
  "AWS access key id": [`AKIA${upper(16)}`, `ASIA${upper(16)}`],
  "private key": ["RSA ", "EC ", "OPENSSH ", "PGP ", ""].map(
    (kind) =>
      `${"-".repeat(5)}BEGIN ${kind}PRIVATE KEY${kind === "PGP " ? " BLOCK" : ""}${"-".repeat(5)}`,
  ),
  "Slack token": ["xoxb", "xoxp"].map((p) => `${p}-${rep("1234567890-", 24)}`),
  "npm token": [`npm_${alnum(36)}`],
};

describe("secrets: findSecrets", () => {
  it("secrets: has a detecting sample for every pattern family", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(SECRET_PATTERNS.map((p) => p.family).sort());
  });

  for (const [family, samples] of Object.entries(SAMPLES)) {
    it(`secrets: detects a ${family}`, () => {
      for (const sample of samples) {
        const findings = findSecrets(`first line\nconst value = "${sample}";\n`);
        expect(findings).toEqual([{ line: 2, family, prefix: expect.any(String) }]);
        expect(sample.startsWith(findings[0].prefix)).toBe(true);
      }
    });
  }

  it("secrets: ignores prefixes without a token, prose, and near misses", () => {
    const text = [
      "GitHub tokens start with ghp_, ghs_ or github_pat_; AWS key ids start with AKIA.",
      `ghp_${alnum(35)} is one short`,
      `ghp_${alnum(37)} is one long`,
      `ghs_${alnum(35)} is one short`,
      `xghp_${alnum(36)} is inside a word`,
      `AKIA${upper(15)} is short and AKIA${upper(16).toLowerCase()} is lower case`,
      "npm_ alone, xoxb- alone, BEGIN PUBLIC KEY",
    ].join("\n");
    expect(findSecrets(text)).toEqual([]);
  });

  it("secrets: reports every match with its line", () => {
    const token = SAMPLES["npm token"][0];
    const findings = findSecrets(`${token} ${token}\n\n${SAMPLES["AWS access key id"][0]}`);
    expect(findings.map((f) => [f.line, f.family])).toEqual([
      [1, "npm token"],
      [1, "npm token"],
      [3, "AWS access key id"],
    ]);
  });
});

describe("secrets: formatFinding", () => {
  it("secrets: shows the prefix only, never the secret", () => {
    const token = SAMPLES["GitHub token"][0];
    const [finding] = findSecrets(token);
    const line = formatFinding(".aletha/evidence/9/P1.txt", finding);
    expect(line).toBe(".aletha/evidence/9/P1.txt:1: GitHub token (ghp_…)");
    expect(line).not.toContain(token.slice(4));
  });
});

describe("secrets: check", () => {
  let dir;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  function repo(files) {
    dir = mkdtempSync(join(tmpdir(), "aletha-secrets-"));
    initScratchGit({ cwd: dir, env: process.env, quiet: true });
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    return dir;
  }

  it("secrets: finds tokens in transcripts, next to a NUL and in invalid UTF-8; skips ignored files", () => {
    const token = SAMPLES["GitHub token"][1];
    const root = repo({
      ".gitignore": "ignored.txt\n",
      "ignored.txt": token,
      "nul.txt": Buffer.concat([Buffer.from([0, 10]), Buffer.from(token)]),
      "latin.txt": Buffer.concat([Buffer.from([0xff, 0xfe, 10]), Buffer.from(token)]),
      ".aletha/evidence/7/P1.txt": `ok\n${token}\n`,
      "clean.md": "nothing here\n",
    });
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output.split("\n")).toEqual([
      ".aletha/evidence/7/P1.txt:2: GitHub token (gho_…)",
      "latin.txt:2: GitHub token (gho_…)",
      "nul.txt:2: GitHub token (gho_…)",
      "3 problem(s) in 5 files (matches redacted)",
    ]);
    expect(result.output).not.toContain(token.slice(4));
  });

  it("secrets: skips a tracked file deleted from the working tree", () => {
    const root = repo({ "a.txt": "hello\n", "gone.txt": "bye\n" });
    expect(run("git", ["add", "-A"], { cwd: root }).code).toBe(0);
    unlinkSync(join(root, "gone.txt"));
    expect(check(root)).toEqual({ status: "pass", output: "1 files scanned" });
  });

  it("secrets: is red when there is nothing to scan", () => {
    const result = check(repo({}));
    expect(result.status).toBe("fail");
    expect(result.output).toContain("no file to scan");
  });

  it("secrets: is red on a listed file it cannot read", { skip: process.getuid?.() === 0 }, () => {
    const root = repo({ "a.txt": "hello\n", "locked.txt": "x\n" });
    chmodSync(join(root, "locked.txt"), 0o000);
    const result = check(root);
    chmodSync(join(root, "locked.txt"), 0o600);
    expect(result.status).toBe("fail");
    expect(result.output).toContain("locked.txt: cannot read it (EACCES)");
  });

  it("secrets: refuses a file name that is not valid UTF-8", () => {
    const root = repo({ "a.txt": "hello\n" });
    const blob = run("git", ["hash-object", "-w", "a.txt"], { cwd: root }).stdout.trim();
    const entry = Buffer.concat([
      Buffer.from(`100644 ${blob}\tbad`),
      Buffer.from([0xff]),
      Buffer.from(".txt\n"),
    ]);
    expect(run("git", ["update-index", "--index-info"], { cwd: root, input: entry }).code).toBe(0);
    expect(() => check(root)).toThrow(/not valid UTF-8/);
  });
});

describe("secrets: findSecretsInBytes", () => {
  it("secrets: finds a token stored as UTF-16 LE or BE", () => {
    const token = SAMPLES["npm token"][0];
    const littleEndian = Buffer.from(`x\n${token}\n`, "utf16le");
    const bigEndian = Buffer.from(littleEndian).swap16();
    for (const bytes of [littleEndian, bigEndian]) {
      const findings = findSecretsInBytes(bytes);
      expect(findings.map((f) => [f.line, f.family])).toEqual([[2, "npm token"]]);
    }
    const twice = findSecretsInBytes(Buffer.from(`\0${token}`));
    expect(twice).toHaveLength(1);
  });
});
