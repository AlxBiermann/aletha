import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { run } from "../../lib/sh.mjs";
import { check, findSecrets, formatFinding, isBinary } from "./secrets.mjs";

// Secret-shaped strings are built at run time, so this file holds none the scan would find.
const rep = (chars, n) => chars.repeat(Math.ceil(n / chars.length)).slice(0, n);
const alnum = (n) => rep("aB3dE6gH9k", n);
const upper = (n) => rep("QWERTY2345", n);
const SAMPLES = {
  "GitHub token": ["ghp", "gho", "ghu", "ghs", "ghr"].map((p) => `${p}_${alnum(36)}`),
  "GitHub fine-grained token": [`github_pat_${alnum(22)}_${alnum(59)}`],
  "AWS access key id": [`AKIA${upper(16)}`, `ASIA${upper(16)}`],
  "private key": ["RSA ", "EC ", "OPENSSH ", ""].map(
    (kind) => `${"-".repeat(5)}BEGIN ${kind}PRIVATE KEY${"-".repeat(5)}`,
  ),
  "Slack token": ["xoxb", "xoxp"].map((p) => `${p}-${rep("1234567890-", 24)}`),
  "npm token": [`npm_${alnum(36)}`],
};

describe("secrets: findSecrets", () => {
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
      "GitHub tokens start with ghp_ or github_pat_; AWS key ids start with AKIA.",
      `ghp_${alnum(35)} is one short`,
      `ghp_${alnum(37)} is one long`,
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
    const line = formatFinding(".trellis/evidence/9/P1.txt", finding);
    expect(line).toBe(".trellis/evidence/9/P1.txt:1: GitHub token (ghp_…)");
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
    dir = mkdtempSync(join(tmpdir(), "trellis-secrets-"));
    expect(run("git", ["init", "-q"], { cwd: dir }).code).toBe(0);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(join(dir, path, ".."), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    return dir;
  }

  it("secrets: finds a token in an untracked transcript and skips ignored and binary files", () => {
    const token = SAMPLES["GitHub token"][1];
    const root = repo({
      ".gitignore": "ignored.txt\n",
      "ignored.txt": token,
      "bin.dat": Buffer.concat([Buffer.from([0]), Buffer.from(token)]),
      ".trellis/evidence/7/P1.txt": `ok\n${token}\n`,
      "clean.md": "nothing here\n",
    });
    const result = check(root);
    expect(result.status).toBe("fail");
    expect(result.output.split("\n")).toEqual([
      ".trellis/evidence/7/P1.txt:2: GitHub token (gho_…)",
      "1 secret(s) found in 3 text files (matches redacted)",
    ]);
    expect(result.output).not.toContain(token.slice(4));
  });

  it("secrets: passes a clean tree", () => {
    expect(check(repo({ "a.txt": "hello\n" }))).toEqual({
      status: "pass",
      output: "1 text files scanned",
    });
  });

  it("secrets: treats a NUL in the first bytes as binary", () => {
    expect(isBinary(Buffer.from("text"))).toBe(false);
    expect(isBinary(Buffer.from([65, 0, 66]))).toBe(true);
  });
});
