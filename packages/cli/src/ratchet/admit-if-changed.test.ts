import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { initScratchGit, runCli } from "../testing/index.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures/ratchet");
const BASELINE = "baseline.json";
const BASE = "refs/remotes/origin/main";
const CONFIG = "eslint.config.js";
const IF_CHANGED = "--admit-new-rules-if-changed";
const THREE = "three-violations.json";
const KNOWN_ROSE = "existing-rule-new-file.json";

/** The environment without inherited `GIT_*` variables (a git hook sets `GIT_DIR`). */
const ENV = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")),
);

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(dir: string, ...args: string[]): string {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false"];
  const result = spawnSync("git", [...identity, ...args], { cwd: dir, encoding: "utf8", env: ENV });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

function ratchet(cwd: string, eslintJson: string, ...extra: string[]) {
  const args = ["ratchet", "check", "--eslint-json", eslintJson, "--baseline", BASELINE, ...extra];
  const result = runCli(args, { cwd, env: ENV });
  return { code: result.status, out: result.stdout + result.stderr };
}

/** `check --base <BASE> --admit-new-rules-if-changed <paths>` on `eslintJson`. */
const ifChanged = (dir: string, eslintJson: string, ...paths: string[]) =>
  ratchet(dir, eslintJson, "--base", BASE, IF_CHANGED, ...paths);

/**
 * A git repo whose `main` commit holds `eslint.config.js` and the baseline of the two-violation
 * fixture, `BASE` at it, on a branch `feature` whose working baseline was initialised from
 * `raisedFrom`: `three-violations.json` adds the new rule `prefer-const`,
 * `existing-rule-new-file.json` also a count of the known rule `eqeqeq`.
 */
function branch(raisedFrom: string): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-if-changed-"));
  temps.push(dir);
  for (const name of ["two-violations.json", THREE, KNOWN_ROSE]) {
    copyFileSync(join(FIXTURES, name), join(dir, name));
  }
  writeFileSync(join(dir, CONFIG), "export default [];\n");
  expect(
    runCli(
      [
        "ratchet",
        "update",
        "--init",
        "--eslint-json",
        "two-violations.json",
        "--baseline",
        BASELINE,
      ],
      { cwd: dir, env: ENV },
    ).status,
  ).toBe(0);
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "base");
  git(dir, "update-ref", BASE, "HEAD");
  git(dir, "switch", "-qc", "feature");
  rmSync(join(dir, BASELINE));
  const init = ["ratchet", "update", "--init", "--eslint-json", raisedFrom, "--baseline", BASELINE];
  expect(runCli(init, { cwd: dir, env: ENV }).status).toBe(0);
  return dir;
}

const ADMITTED = (paths: string, verb = "differs") =>
  `ratchet ok: 3 file(s) linted, 3 violation(s) within the baseline ${BASELINE}\n` +
  `ratchet base: ${paths} ${verb} from the merge base with ${BASE}: new rules are admitted\n` +
  `ratchet base: new rule prefer-const admitted: 1 count(s) in 1 file(s), not in ${BASE}'s baseline\n` +
  `ratchet base ok: ${BASELINE} is within ${BASE}\n`;

const ABOVE = (rule: string) =>
  `src/c.ts: ${rule} 1 > 0 allowed on ${BASE}\n` +
  `ratchet check failed: 1 count(s) of ${BASELINE} above ${BASE}:${BASELINE}\n` +
  "fix: the baseline only shrinks: restore these counts from the base and fix the violations instead; raising the baseline is an owner decision\n";

const NOT_ADMITTED = (listed: string) =>
  ABOVE("prefer-const") +
  `new rule(s) unknown to ${BASE}'s baseline: prefer-const; a rule just turned on is admitted only along with a change to ${listed}, in a change the owner merges\n`;

describe("aletha ratchet check --base --admit-new-rules-if-changed", () => {
  it("admits a new rule's counts when a listed path differs from the merge base", () => {
    const dir = branch(THREE);
    writeFileSync(join(dir, CONFIG), "export default [{ rules: { 'prefer-const': 'error' } }];\n");
    git(dir, "commit", "-qam", "turn on prefer-const");
    expect(ifChanged(dir, THREE, "package.json", CONFIG)).toEqual({
      code: 0,
      out: ADMITTED(CONFIG),
    });
  });

  it("refuses a new rule's counts when no listed path differs", () => {
    const dir = branch(THREE);
    expect(ifChanged(dir, THREE, CONFIG)).toEqual({ code: 1, out: NOT_ADMITTED(CONFIG) });
    expect(ifChanged(dir, THREE, CONFIG, "absent.js")).toEqual({
      code: 1,
      out: NOT_ADMITTED(`one of ${CONFIG}, absent.js`),
    });
  });

  it("refuses a known rule's rise even when a listed path differs", () => {
    const dir = branch(KNOWN_ROSE);
    writeFileSync(join(dir, CONFIG), "export default [{ rules: { 'prefer-const': 'error' } }];\n");
    expect(ifChanged(dir, KNOWN_ROSE, CONFIG)).toEqual({
      code: 1,
      out:
        `ratchet base: ${CONFIG} differs from the merge base with ${BASE}: new rules are admitted\n` +
        ABOVE("eqeqeq"),
    });
  });

  describe("decides by the merge base", () => {
    it("counts an uncommitted change, an untracked file, a rename and a deletion as changed", () => {
      const dir = branch(THREE);
      writeFileSync(join(dir, CONFIG), "export default [{}];\n");
      expect(ifChanged(dir, THREE, CONFIG)).toEqual({ code: 0, out: ADMITTED(CONFIG) });
      git(dir, "checkout", "--", CONFIG);
      writeFileSync(join(dir, "new.config.js"), "export default [];\n");
      expect(ifChanged(dir, THREE, "new.config.js")).toEqual({
        code: 0,
        out: ADMITTED("new.config.js"),
      });
      rmSync(join(dir, "new.config.js"));
      git(dir, "mv", CONFIG, "renamed.config.js");
      expect(ifChanged(dir, THREE, CONFIG, "renamed.config.js")).toEqual({
        code: 0,
        out: ADMITTED(`${CONFIG}, renamed.config.js`, "differ"),
      });
      git(dir, "mv", "renamed.config.js", CONFIG);
      rmSync(join(dir, CONFIG));
      expect(ifChanged(dir, THREE, CONFIG)).toEqual({ code: 0, out: ADMITTED(CONFIG) });
    });

    it("does not count a byte-identical file whose attributes alone the branch changed", () => {
      const dir = branch(THREE);
      git(dir, "switch", "-q", "main");
      writeFileSync(join(dir, "package.json"), '{\r\n  "name": "x"\r\n}\r\n');
      git(dir, "add", "package.json");
      git(dir, "commit", "-qm", "a CRLF manifest", "--", "package.json");
      git(dir, "update-ref", BASE, "HEAD");
      git(dir, "switch", "-q", "feature");
      git(dir, "merge", "-q", "--ff-only", "main");
      writeFileSync(join(dir, ".gitattributes"), "package.json text\n");
      git(dir, "add", ".gitattributes");
      git(dir, "commit", "-qm", "normalize the manifest", "--", ".gitattributes");
      // An index without stat data, as in a fresh clone: git re-reads the file through its filters.
      git(dir, "read-tree", "HEAD");
      expect(ifChanged(dir, THREE, "package.json")).toEqual({
        code: 1,
        out: NOT_ADMITTED("package.json"),
      });
    });

    it("does not count a mixed line-ending file a branch's eol=crlf rewrites on checkout", () => {
      const dir = branch(THREE);
      git(dir, "switch", "-q", "main");
      writeFileSync(join(dir, "package.json"), '{\r\n"a":1\n}\n');
      git(dir, "add", "package.json");
      git(dir, "commit", "-qm", "a mixed manifest", "--", "package.json");
      git(dir, "update-ref", BASE, "HEAD");
      git(dir, "switch", "-q", "feature");
      git(dir, "merge", "-q", "--ff-only", "main");
      writeFileSync(join(dir, ".gitattributes"), "package.json eol=crlf\n");
      git(dir, "add", ".gitattributes");
      git(dir, "commit", "-qm", "check the manifest out with CRLF", "--", ".gitattributes");
      // A fresh checkout under the new attributes writes every line ending as CRLF.
      rmSync(join(dir, "package.json"));
      git(dir, "checkout", "--", "package.json");
      git(dir, "read-tree", "HEAD");
      expect(ifChanged(dir, THREE, "package.json")).toEqual({
        code: 1,
        out: NOT_ADMITTED("package.json"),
      });
    });

    it("ignores a change only <ref> made since the merge base", () => {
      const dir = branch(THREE);
      git(dir, "switch", "-q", "main");
      writeFileSync(join(dir, CONFIG), "export default [{}];\n");
      git(dir, "commit", "-qm", "main changes the config", "--", CONFIG);
      git(dir, "update-ref", BASE, "HEAD");
      git(dir, "switch", "-q", "feature");
      expect(ifChanged(dir, THREE, CONFIG)).toEqual({ code: 1, out: NOT_ADMITTED(CONFIG) });
    });

    it("admits nothing without a merge base and says so first", () => {
      const dir = branch(THREE);
      const tree = git(dir, "rev-parse", "HEAD^{tree}");
      git(dir, "update-ref", BASE, git(dir, "commit-tree", tree, "-m", "unrelated"));
      writeFileSync(join(dir, CONFIG), "export default [{}];\n");
      expect(ifChanged(dir, THREE, CONFIG)).toEqual({
        code: 1,
        out:
          `ratchet base: no merge base of HEAD and ${BASE}: new rules are not admitted\n` +
          NOT_ADMITTED(CONFIG),
      });
    });
  });

  describe("reads :(glob)<pattern> as a glob", () => {
    const GLOB = ":(glob)**/Cargo.toml";
    const MEMBER = "crates/a/Cargo.toml";

    /** `branch(THREE)` whose base also holds a root and a member manifest and `crates/a/lib.rs`. */
    function workspace(): string {
      const dir = branch(THREE);
      git(dir, "switch", "-q", "main");
      mkdirSync(join(dir, "crates/a"), { recursive: true });
      const files = ["Cargo.toml", MEMBER, "crates/a/lib.rs"];
      for (const file of files) writeFileSync(join(dir, file), "old\n");
      git(dir, "add", ...files);
      git(dir, "commit", "-qm", "a workspace", "--", ...files);
      git(dir, "update-ref", BASE, "HEAD");
      git(dir, "switch", "-q", "feature");
      git(dir, "merge", "-q", "--ff-only", "main");
      return dir;
    }

    const edit = (dir: string, file: string) => {
      writeFileSync(join(dir, file), "new\n");
    };

    it.each<[string, (dir: string) => void]>([
      [
        "a committed edit of a member's manifest",
        (dir) => {
          edit(dir, MEMBER);
          git(dir, "commit", "-qm", "member lints", "--", MEMBER);
        },
      ],
      [
        "a staged edit of a member's manifest",
        (dir) => {
          edit(dir, MEMBER);
          git(dir, "add", MEMBER);
        },
      ],
      [
        "an edit of a member's manifest in the working tree",
        (dir) => {
          edit(dir, MEMBER);
        },
      ],
      [
        "an untracked manifest of a new member",
        (dir) => {
          mkdirSync(join(dir, "crates/b"));
          edit(dir, "crates/b/Cargo.toml");
        },
      ],
      [
        "a deleted member's manifest",
        (dir) => {
          rmSync(join(dir, MEMBER));
        },
      ],
      [
        "an edit of the root manifest",
        (dir) => {
          edit(dir, "Cargo.toml");
        },
      ],
    ])("a glob admits on %s", (_, change) => {
      const dir = workspace();
      change(dir);
      expect(ifChanged(dir, THREE, GLOB)).toEqual({ code: 0, out: ADMITTED(GLOB) });
    });

    it("a glob does not admit on another file's change, nor does its text without the prefix", () => {
      const dir = workspace();
      edit(dir, "crates/a/lib.rs");
      expect(ifChanged(dir, THREE, GLOB)).toEqual({ code: 1, out: NOT_ADMITTED(GLOB) });
      edit(dir, MEMBER);
      expect(ifChanged(dir, THREE, "**/Cargo.toml")).toEqual({
        code: 1,
        out: NOT_ADMITTED("**/Cargo.toml"),
      });
    });

    it("a glob is matched below the working directory", () => {
      const dir = workspace();
      mkdirSync(join(dir, "sub"));
      const reports = ["--eslint-json", `../${THREE}`, "--baseline", `../${BASELINE}`];
      const check = ["ratchet", "check", ...reports, "--base", BASE, IF_CHANGED, GLOB];
      edit(dir, MEMBER);
      expect(runCli(check, { cwd: join(dir, "sub"), env: ENV }).status).toBe(1);
      edit(dir, "sub/Cargo.toml");
      expect(runCli(check, { cwd: join(dir, "sub"), env: ENV }).status).toBe(0);
    });

    it("refuses a glob for everything or outside the working directory, and other pathspec magic", () => {
      const dir = workspace();
      edit(dir, MEMBER);
      const refused = [
        ...[":(glob)", ":(glob)**", ":(glob)**/*", ":(glob)*/[a-z]*", ":(glob)/Cargo.toml"],
        ...[":(glob)../**/Cargo.toml", ":(glob)a/../../Cargo.toml", ":(glob)crates/"],
        ...[":(top)Cargo.toml", ":(glob,icase)**/cargo.toml", ":!Cargo.lock", ":/Cargo.toml"],
      ];
      const { code, out } = ifChanged(dir, THREE, GLOB, ...refused);
      expect(code).toBe(1);
      expect(out.trimEnd().split("\n").slice(1)).toEqual(
        refused.map((path) => `  ${JSON.stringify(path)}`),
      );
    });
  });

  it("refuses --admit-new-rules-if-changed without --base, next to an option it excludes, and with a path outside or at the working directory", () => {
    const dir = branch(THREE);
    const clash = (option: string, why: string) => ({
      code: 1,
      out: `ratchet: ${IF_CHANGED} and ${option} exclude each other; ${why}\n`,
    });
    expect(ratchet(dir, THREE, IF_CHANGED, CONFIG)).toEqual({
      code: 1,
      out: `ratchet check: ${IF_CHANGED} needs --base <ref>; it compares the listed paths with the merge base of HEAD and <ref>\n`,
    });
    expect(ifChanged(dir, THREE, CONFIG, "--admit-new-rules")).toEqual(
      clash("--admit-new-rules", "--admit-new-rules admits new rules whatever the change"),
    );
    expect(ratchet(dir, THREE, IF_CHANGED, CONFIG, "--files", "src/a.ts")).toEqual(
      clash("--files", "--files judges the listed files against their own baseline entries"),
    );
    expect(ifChanged(dir, THREE, CONFIG, "--admit-from", THREE)).toEqual(
      clash("--admit-from", "--admit-from admits what the config change adds, new rules included"),
    );
    const paths = [IF_CHANGED, "/etc/passwd", "../x", "a/../../x", ".", `${IF_CHANGED}=-x`];
    expect(ratchet(dir, THREE, "--base", BASE, ...paths)).toEqual({
      code: 1,
      out:
        `ratchet check: ${IF_CHANGED}: path(s) empty, starting with -, absolute, the working directory itself or outside it; list paths below it, or globs as :(glob)<pattern>, the only pathspec magic taken\n` +
        '  "/etc/passwd"\n  "../x"\n  "a/../../x"\n  "."\n  "-x"\n',
    });
  });
});
