// The former Stage 0 checks `dead-code`, `repo-files`, `secrets` and `actions-pinned` run on their
// own (#394) through tool.mjs, as their rows of .aletha/gate.json call them: what each prints and
// its exit code, which are what Stage 0's `--row` printed, and that the script of the judge, never
// the judged tree's copy, judges the tree.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ROOT, run } from "../../lib/sh.mjs";

const temps = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A git work tree holding `files` (path → content), nothing committed. */
function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), "aletha-row-script-"));
  temps.push(dir);
  expect(run("git", ["init", "-q"], { cwd: dir }).code).toBe(0);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** `node <this checkout>/tools/gate/checks/<id>.mjs <args…>`, run from the judged tree. */
const script = (id, args, cwd = tmpdir()) =>
  run(process.execPath, [join(ROOT, "tools", "gate", "checks", `${id}.mjs`), ...args], { cwd });

/** The judged tree's own copy of a script that always passes. */
const passing = (id) => ({ [`tools/gate/checks/${id}.mjs`]: "process.exit(0);\n" });
const TOKEN = `ghp_${"a1B2".repeat(9)}`;
const PIN = "pin <owner>/<repo>@<40-hex commit sha> # <tag>";
const DEAD_CODE_DATA = JSON.stringify({ analysed: ["tools/**"], skipped: [], entries: [] });

describe("the former Stage 0 checks as standalone scripts", () => {
  it("a red tree: the check's findings only, exit 1, judged by this script and not the tree's copy", () => {
    const cases = [
      [
        "repo-files",
        { "CLAUDE.md": "x\n" },
        "CLAUDE.md: agent instructions file read instead of AGENTS.md\n",
      ],
      [
        "secrets",
        { "leak.txt": `${TOKEN}\n` },
        "leak.txt:1: GitHub token (ghp_…)\n1 problem(s) in 2 files (matches redacted)\n",
      ],
      [
        "actions-pinned",
        {
          ".github/workflows/x.yml": "jobs:\n  a:\n    steps:\n      - uses: actions/checkout@v7\n",
        },
        `.github/workflows/x.yml:4: actions/checkout@v7 is not pinned to a commit SHA; ${PIN}\n`,
      ],
    ];
    for (const [id, files, findings] of cases) {
      const root = repo({ ...files, ...passing(id) });
      expect(script(id, ["--root", root]), id).toEqual({
        code: 1,
        stdout: findings,
        stderr: "",
        out: findings,
      });
    }
    const root = repo({
      "tools/gate/checks/dead-code.json": DEAD_CODE_DATA,
      ...passing("dead-code"),
    });
    const deadCode = script("dead-code", ["--root", root]);
    expect(deadCode.code).toBe(1);
    expect(deadCode.stdout).toContain(`run \`pnpm install\` in ${root}`);
    expect(deadCode.stdout).not.toMatch(/^(✔|✖|–|fix:|gate:)/m);
  });

  it("a green tree prints nothing and exits 0; a skip prints only its reason", () => {
    const root = repo({ "README.md": "hello\n" });
    for (const id of ["repo-files", "secrets"]) {
      expect(script(id, ["--root", root]), id).toMatchObject({ code: 0, stdout: "", stderr: "" });
    }
    expect(script("actions-pinned", ["--root", root])).toMatchObject({
      code: 0,
      stdout: "no workflow or action.yml files\n",
      stderr: "",
    });
  });

  it("a relative --root is the judged tree under the working directory", () => {
    const root = repo({ "CLAUDE.md": "x\n" });
    expect(script("repo-files", ["--root", "."], root)).toMatchObject({
      code: 1,
      stdout: "CLAUDE.md: agent instructions file read instead of AGENTS.md\n",
    });
  });

  it("a check that throws is red with its error, as Stage 0's runner reported it", () => {
    const root = repo({ "a.txt": "hello\n" });
    const blob = run("git", ["hash-object", "-w", "a.txt"], { cwd: root }).stdout.trim();
    const entry = Buffer.concat([
      Buffer.from(`100644 ${blob}\tbad`),
      Buffer.from([0xff]),
      Buffer.from(".txt\n"),
    ]);
    expect(run("git", ["update-index", "--index-info"], { cwd: root, input: entry }).code).toBe(0);
    for (const id of ["repo-files", "secrets", "actions-pinned"]) {
      const result = script(id, ["--root", root]);
      expect(result.code, id).toBe(1);
      expect(result.stdout, id).toMatch(/^Error: file names that are not valid UTF-8 \(/);
    }
  });

  it("refuses any arguments but --root <dir> with its usage and exit 2", () => {
    const root = repo({});
    for (const id of ["dead-code", "repo-files", "secrets", "actions-pinned"]) {
      const usage = `usage: node tools/gate/checks/${id}.mjs --root <dir>`;
      for (const args of [[], ["--root"], ["--root", root, "--only", "x"], [root]]) {
        expect(script(id, args), `${id} ${args.join(" ")}`).toEqual({
          code: 2,
          stdout: "",
          stderr: `${usage}\n`,
          out: `${usage}\n`,
        });
      }
      const missing = script(id, ["--root", join(root, "missing")]);
      expect(missing.code).toBe(2);
      expect(missing.stderr).toMatch(/^--root .*missing is not a directory; usage: /);
    }
  });
});
