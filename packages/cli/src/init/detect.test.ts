import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { onOneLine } from "@aletha/core";
import { afterEach, describe, expect, it } from "vitest";
import { hookCommand } from "../hook/index.ts";
import { initDetect, readRepoFacts } from "./detect.ts";

const FIXTURES = resolve(import.meta.dirname, "../../../../fixtures");
const NO_HARNESS_NO_CI = ["typescript: no", "build tools: none", "harness: none", "ci: none"];

let temps: string[] = [];
afterEach(() => {
  for (const dir of temps) rmSync(dir, { recursive: true, force: true });
  temps = [];
});

/** A temp root holding `files` (path to content). */
function root(files: Record<string, string> = {}): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-detect-")));
  temps.push(dir);
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** The `package manager` line a reference fixture must give: its own `packageManager` field. */
function managerLine(fixture: string): string {
  const manifest = JSON.parse(readFileSync(join(FIXTURES, fixture, "package.json"), "utf8")) as {
    packageManager: string;
  };
  expect(manifest.packageManager).toMatch(/^pnpm@\d/);
  return `package manager: pnpm (packageManager ${manifest.packageManager})`;
}

describe("initDetect on the reference fixtures", () => {
  it.each([
    ["reference/vite-react", "stack: vite-react (dependencies vite and react)"],
    ["reference/next", "stack: next (dependency next)"],
    ["reference/electron", "stack: electron (dependency electron)"],
  ])("reads %s as a plain folder", (fixture, stack) => {
    expect(initDetect(join(FIXTURES, fixture))).toEqual({
      code: 0,
      lines: [stack, managerLine(fixture), ...NO_HARNESS_NO_CI],
    });
  });
});

describe("initDetect on the init fixtures", () => {
  it("finds every harness, the workflow file and npm by its lockfile", () => {
    expect(initDetect(join(FIXTURES, "init/detect/harnesses"))).toEqual({
      code: 0,
      lines: [
        "stack: node (no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react)",
        "package manager: npm (package-lock.json)",
        "typescript: no",
        "build tools: none",
        "harness: claude, codex, cursor, omp (.claude, .codex, .cursor, .omp)",
        "ci: github-actions (.github/workflows/ci.yml)",
      ],
    });
  });

  it("refuses lockfiles of two managers, naming both and the field", () => {
    expect(initDetect(join(FIXTURES, "init/detect/two-lockfiles"))).toEqual({
      code: 1,
      lines: [
        "init detect: package-lock.json (npm) and yarn.lock (yarn) are lockfiles of 2 package managers: delete the stale ones, or name the manager in the packageManager field of package.json",
      ],
    });
  });

  it("finds Cargo at a root without package.json and guesses no JavaScript value", () => {
    expect(initDetect(join(FIXTURES, "init/detect/cargo"))).toEqual({
      code: 0,
      lines: [
        "stack: none (no package.json)",
        "package manager: none (no package.json)",
        "typescript: no",
        "build tools: cargo (Cargo.toml)",
        "harness: none",
        "ci: none",
      ],
    });
  });

  it("shows the JavaScript values and the build tools of a root with both", () => {
    expect(initDetect(join(FIXTURES, "init/detect/mixed")).lines).toEqual([
      "stack: node (no dependency electron, next, @angular/core, nuxt, vue, solid-js, or vite with react)",
      "package manager: npm (package-lock.json)",
      "typescript: no",
      "build tools: maven (pom.xml)",
      "harness: none",
      "ci: none",
    ]);
  });

  it("refuses uv.lock with poetry.lock, naming both", () => {
    expect(initDetect(join(FIXTURES, "init/detect/two-python-locks"))).toEqual({
      code: 1,
      lines: [
        "init detect: uv.lock (uv) and poetry.lock (poetry) are lockfiles of 2 package managers next to pyproject.toml: delete the stale one",
      ],
    });
  });

  it("refuses a folder with no manifest init knows, naming the manifests", () => {
    expect(initDetect(join(FIXTURES, "init/detect/no-manifest"))).toEqual({
      code: 1,
      lines: [
        "init detect: no manifest init knows at the root: init reads package.json, pom.xml, build.gradle, build.gradle.kts, settings.gradle, settings.gradle.kts, Cargo.toml, pyproject.toml, requirements.txt, composer.json, go.mod and go.work; run it in the folder that holds one",
      ],
    });
  });
});

describe("readRepoFacts", () => {
  it("hands over the root's entry names, the workflow files and the parsed manifest", () => {
    const dir = root({
      "package.json": '{"name":"app"}',
      "src/index.js": "",
      ".github/workflows/ci.yml": "",
      ".github/workflows/nested/deep.yml": "",
    });
    const reading = readRepoFacts(dir);
    if (!("facts" in reading)) throw new Error(reading.problems.join("\n"));
    expect([...reading.facts.entries].sort()).toEqual([".github", "package.json", "src"]);
    expect(reading.facts.workflows).toEqual(["ci.yml"]);
    expect(reading.facts.packageJson).toEqual({ json: { name: "app" } });
  });

  it("refuses a root that is missing, a file, or below a file", () => {
    const dir = root({ "package.json": "{}" });
    for (const path of ["missing", "package.json", "package.json/below"]) {
      const typed = join(dir, path);
      expect(readRepoFacts(typed)).toEqual({
        problems: [`${typed} is no folder: name the repository's root folder with --root`],
      });
    }
  });

  it("reads a root that is itself a symlink to a folder", () => {
    const dir = root({ "app/package.json": '{"dependencies":{"next":"16.4.6"}}' });
    symlinkSync("app", join(dir, "link"));
    expect(initDetect(join(dir, "link")).lines[0]).toBe("stack: next (dependency next)");
  });

  it("refuses a package.json that is a symlink or a folder, and never reads through it", () => {
    const dir = root({ "elsewhere/package.json": '{"dependencies":{"next":"16.4.6"}}' });
    symlinkSync("elsewhere/package.json", join(dir, "package.json"));
    expect(initDetect(dir)).toEqual({
      code: 1,
      lines: [
        "init detect: package.json is a symlink: init reads the manifest only from a regular file; put the file itself at the root",
      ],
    });
    rmSync(join(dir, "package.json"));
    mkdirSync(join(dir, "package.json"));
    expect(initDetect(dir).lines).toEqual([
      "init detect: package.json is no file: init reads the manifest only from a regular file; put the file itself at the root",
    ]);
  });

  it("refuses a package.json that is not JSON, on one line whatever the file holds", () => {
    for (const text of ["{ name: app }", "", "\u001b[31mred\nci: none\r"]) {
      const { code, lines } = initDetect(root({ "package.json": text }));
      expect(code).toBe(1);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^init detect: package\.json is not JSON \(.+\): fix its syntax$/);
      expect(lines[0]).toBe(onOneLine(lines[0] ?? ""));
    }
  });

  it.skipIf(process.getuid?.() === 0).each([
    ["a workflows folder it may not list", ".github/workflows", 0o000],
    ["a package.json it may not read", "package.json", 0o000],
    ["a root it may not list", "", 0o300],
  ])("refuses %s with one line naming the path, not a stack trace", (_name, path, mode) => {
    const dir = root({ "package.json": "{}", ".github/workflows/ci.yml": "" });
    const locked = path === "" ? dir : join(dir, path);
    const before = statSync(locked).mode;
    chmodSync(locked, mode);
    try {
      expect(initDetect(dir)).toEqual({
        code: 1,
        lines: [
          `init detect: ${locked} cannot be read (EACCES): check that init may read it and the folder it is in`,
        ],
      });
    } finally {
      chmodSync(locked, before);
    }
  });

  it("follows no symlink in place of .github or workflows, and counts regular files only", () => {
    const dir = root({
      "package.json": "{}",
      "real/workflows/ci.yml": "",
      "real/ci.yml": "",
    });
    symlinkSync("real", join(dir, ".github"));
    expect(initDetect(dir).lines.at(-1)).toBe("ci: none");
    rmSync(join(dir, ".github"));
    mkdirSync(join(dir, ".github"));
    symlinkSync("../real/workflows", join(dir, ".github/workflows"));
    expect(initDetect(dir).lines.at(-1)).toBe("ci: none");
    rmSync(join(dir, ".github/workflows"));
    mkdirSync(join(dir, ".github/workflows/folder.yml"), { recursive: true });
    symlinkSync("../../real/ci.yml", join(dir, ".github/workflows/linked.yml"));
    expect(initDetect(dir).lines.at(-1)).toBe("ci: none");
    writeFileSync(join(dir, ".github/workflows/release.yaml"), "");
    expect(initDetect(dir).lines.at(-1)).toBe(
      "ci: github-actions (.github/workflows/release.yaml)",
    );
  });

  it("writes nothing into the root: every path and every file's content stay as they were", () => {
    const dir = root({
      "package.json": '{"packageManager":"pnpm@11.25.0"}',
      "yarn.lock": "",
      ".github/workflows/ci.yml": "on: push\n",
      ".claude/settings.json": "{}",
    });
    const snapshot = (): string[] =>
      readdirSync(dir, { recursive: true, encoding: "utf8" })
        .sort((a, b) => (a < b ? -1 : Number(a > b)))
        .map((path) => {
          const stat = statSync(join(dir, path));
          const content = stat.isFile() ? readFileSync(join(dir, path), "utf8") : "folder";
          return `${path}\n${String(stat.mtimeMs)}\n${content}`;
        });
    const before = snapshot();
    expect(initDetect(dir).code).toBe(0);
    expect(snapshot()).toEqual(before);
    expect(before).toHaveLength(7);
  });
});

describe("the harness names", () => {
  it("are those `aletha hook stop --harness` takes", () => {
    const stop = hookCommand().commands.find((command) => command.name() === "stop");
    const choices = stop?.options.find((option) => option.long === "--harness")?.argChoices;
    const { lines } = initDetect(join(FIXTURES, "init/detect/harnesses"));
    const found = /^harness: (.+) \(/.exec(lines[4] ?? "")?.[1]?.split(", ");
    expect(found).toEqual(["claude", "codex", "cursor", "omp"]);
    expect([...(choices ?? [])].sort((a, b) => (a < b ? -1 : Number(a > b)))).toEqual(found);
  });
});
