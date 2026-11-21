// `drive.mjs` on scratch layouts: `doctor` requires workspace links to resolve into the repo
// (#102); driver discovery, the driver contract and the runner's verdict (#154).
// Run: pnpm exec vitest run --root .agents/skills/verify-trellis/scripts
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  driverProblems,
  loadDriver,
  makeTempDir,
  readDrivers,
  workspaceLinkProblems,
} from "./drive.mjs";

const LINK = "packages/cli/node_modules/@trellis/core";
const REPAIR = `rm ${LINK} && pnpm install --frozen-lockfile --config.optimistic-repeat-install=false`;
const scratch = [];

afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A temp dir holding the workspace package `packages/core` (`@trellis/core`), removed after. */
function tempTree() {
  const dir = makeTempDir();
  scratch.push(dir);
  mkdirSync(join(dir, "packages/core"), { recursive: true });
  writeFileSync(join(dir, "packages/core/package.json"), '{ "name": "@trellis/core" }\n');
  return dir;
}

/** A scratch repo with this `drive.mjs` and `@trellis/core` linked to `target(linkDir)`. */
function layout(target) {
  const root = tempTree();
  const scripts = join(root, ".agents/skills/verify-trellis/scripts");
  mkdirSync(scripts, { recursive: true });
  copyFileSync(join(import.meta.dirname, "drive.mjs"), join(scripts, "drive.mjs"));
  const linkDir = join(root, "packages/cli/node_modules/@trellis");
  mkdirSync(linkDir, { recursive: true });
  symlinkSync(target(linkDir), join(root, LINK));
  return root;
}

/** A layout whose link points into a copy that has since been deleted, as #56 and #10 left it. */
function deletedCopyLayout() {
  const copy = tempTree();
  const root = layout((linkDir) => relative(linkDir, join(copy, "packages/core")));
  rmSync(copy, { recursive: true, force: true });
  return root;
}

test("P3: a workspace link that resolves outside the repo is a problem with its repair", () => {
  const elsewhere = tempTree();
  const problems = workspaceLinkProblems(layout(() => join(elsewhere, "packages/core")));
  expect(problems).toEqual([
    expect.stringContaining(`workspace link ${LINK} -> ${join(elsewhere, "packages/core")}`),
    `repair from the repo root: ${REPAIR}`,
  ]);
  expect(problems[0]).toContain("outside this repo");
});

test("P3: a workspace link into a deleted copy is a problem with its repair", () => {
  const problems = workspaceLinkProblems(deletedCopyLayout());
  expect(problems).toEqual([
    expect.stringContaining("its target does not exist"),
    `repair from the repo root: ${REPAIR}`,
  ]);
});

test("P3: a workspace link that resolves into the repo is no problem", () => {
  expect(workspaceLinkProblems(layout(() => "../../../core"))).toEqual([]);
});

test("P3: a file in packages/ or in place of a package's node_modules is no problem", () => {
  const root = layout(() => "../../../core");
  writeFileSync(join(root, "packages/.DS_Store"), "");
  mkdirSync(join(root, "packages/docs"));
  writeFileSync(join(root, "packages/docs/node_modules"), "");
  expect(workspaceLinkProblems(root)).toEqual([]);
});

test("P3: doctor exits 1 on a link into a deleted copy and prints the repair, not `pnpm install`", () => {
  const root = deletedCopyLayout();
  const script = join(root, ".agents/skills/verify-trellis/scripts/drive.mjs");
  const result = spawnSync(process.execPath, [script, "doctor"], { cwd: root, encoding: "utf8" });
  const out = result.stdout + result.stderr;
  expect(result.status).toBe(1);
  expect(out).toContain(`✖ repair from the repo root: ${REPAIR}`);
  expect(out).not.toContain("run `pnpm install`");
});

/** A valid driver module with `fixtures`. */
const driver = (fixtures = []) =>
  `export const fixtures = ${JSON.stringify(fixtures)};\nexport default function drive() {}\n`;

/**
 * A scratch repo with this `drive.mjs` in `.agents/skills/verify-trellis/scripts/` and `files`
 * (path → content, relative to that skill folder; `null` makes a folder). Returns both folders.
 */
function skill(files) {
  const root = tempTree();
  const dir = join(root, ".agents/skills/verify-trellis");
  mkdirSync(join(dir, "scripts"), { recursive: true });
  copyFileSync(join(import.meta.dirname, "drive.mjs"), join(dir, "scripts/drive.mjs"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(content === null ? join(dir, path) : dirname(join(dir, path)), { recursive: true });
    if (content !== null) writeFileSync(join(dir, path), content);
  }
  return { root, dir };
}

describe("driver discovery", () => {
  test("P13: readDrivers lists regular <feature>.mjs files, sorted, and names every other entry", () => {
    const { dir } = skill({
      "drivers/b.mjs": driver(),
      "drivers/a-b.mjs": driver(),
      "drivers/throws.mjs": 'throw new Error("imported");\n',
      "drivers/Bad.mjs": driver(),
      "drivers/list.mjs": driver(),
      "drivers/x.mjs.txt": "",
      "drivers/dir.mjs": null,
      "drivers/sub": null,
      "drivers/.DS_Store": "",
    });
    symlinkSync("b.mjs", join(dir, "drivers/link.mjs"));
    const pattern = "not named <feature>.mjs with <feature> matching ^[a-z0-9]+(-[a-z0-9]+)*$";
    expect(readDrivers(join(dir, "drivers"))).toEqual({
      names: ["a-b", "b", "throws"],
      strays: [
        { file: "drivers/Bad.mjs", why: pattern },
        { file: "drivers/dir.mjs", why: "not a regular file" },
        { file: "drivers/link.mjs", why: "a symlink; a driver is a regular file" },
        { file: "drivers/list.mjs", why: 'named after the subcommand "list"' },
        { file: "drivers/sub", why: pattern },
        { file: "drivers/x.mjs.txt", why: pattern },
      ],
    });
  });

  test("P13: a missing drivers/ holds no driver; a symlinked one is a stray", () => {
    const { dir } = skill({ "elsewhere/a.mjs": driver() });
    expect(readDrivers(join(dir, "drivers"))).toEqual({ names: [], strays: [] });
    symlinkSync("elsewhere", join(dir, "drivers"));
    expect(readDrivers(join(dir, "drivers"))).toEqual({
      names: [],
      strays: [{ file: "drivers/", why: "a symlink or a file, not a folder" }],
    });
  });

  test.each(["../scripts/with-copy", "a.b", "a/b", "A", "", "list"])(
    "P13: loadDriver refuses the name %j before reading drivers/",
    async (name) => {
      await expect(loadDriver("/nonexistent", name)).rejects.toThrow(
        `unknown feature "${name}": a feature name matches ^[a-z0-9]+(-[a-z0-9]+)*$`,
      );
    },
  );

  test("P13: loadDriver refuses a missing or symlinked driver without importing it", async () => {
    const marker =
      'import { writeFileSync } from "node:fs";\nwriteFileSync(new URL("./imported", import.meta.url), "");\n';
    const { dir } = skill({
      "elsewhere/target.mjs": marker + driver(),
      "drivers/real.mjs": driver(),
    });
    symlinkSync("../elsewhere/target.mjs", join(dir, "drivers/probe.mjs"));
    await expect(loadDriver(dir, "probe")).rejects.toThrow(
      "drivers/probe.mjs is a symlink; a driver is a regular file",
    );
    await expect(loadDriver(dir, "nope")).rejects.toThrow(
      'unknown feature "nope": no drivers/nope.mjs',
    );
    expect(existsSync(join(dir, "elsewhere/imported"))).toBe(false);
  });

  test("P13: loadDriver checks the contract and returns drive()", async () => {
    const { dir } = skill({
      "drivers/ok.mjs": driver(["a/b.txt"]),
      "drivers/no-default.mjs": "export const fixtures = [];\nexport function drive() {}\n",
      "drivers/no-fixtures.mjs": "export default function drive() {}\n",
      "drivers/escapes.mjs": driver(["../tools/x"]),
      "drivers/absolute.mjs": driver(["/etc/passwd"]),
      "drivers/broken.mjs": "export default function drive( {\n",
    });
    expect(typeof (await loadDriver(dir, "ok"))).toBe("function");
    await expect(loadDriver(dir, "no-default")).rejects.toThrow(
      "drivers/no-default.mjs: the default export must be the function drive()",
    );
    const fixtures = 'it must export fixtures, an array of paths relative to fixtures/ (no "..")';
    for (const name of ["no-fixtures", "escapes", "absolute"]) {
      await expect(loadDriver(dir, name)).rejects.toThrow(`drivers/${name}.mjs: ${fixtures}`);
    }
    await expect(loadDriver(dir, "broken")).rejects.toThrow(
      "drivers/broken.mjs cannot be imported: ",
    );
  });

  test("P13: driverProblems pairs drivers with maps and checks contracts and fixtures", async () => {
    const { root, dir } = skill({
      "drivers/ok.mjs": driver(["ok/file.txt"]),
      "features/ok.md": "",
      "drivers/lonely.mjs": driver(),
      "features/orphan.md": "",
      "drivers/broken.mjs": "export const fixtures = [];\n",
      "features/broken.md": "",
      "drivers/gone.mjs": driver(["gone/x.txt"]),
      "features/gone.md": "",
      "drivers/Bad.mjs": driver(),
      "features/README.md": "",
    });
    mkdirSync(join(root, "fixtures/ok"), { recursive: true });
    writeFileSync(join(root, "fixtures/ok/file.txt"), "");
    expect(await driverProblems(dir, join(root, "fixtures"))).toEqual([
      "drivers/Bad.mjs is not named <feature>.mjs with <feature> matching ^[a-z0-9]+(-[a-z0-9]+)*$; rename or remove it",
      "drivers/broken.mjs: the default export must be the function drive()",
      "fixture missing: fixtures/gone/x.txt (drivers/gone.mjs); restore it from git",
      "drivers/lonely.mjs has no features/lonely.md; add the map (format in features/README.md) or remove the driver",
      'features/orphan.md has no drivers/orphan.mjs; add the driver (contract in SKILL.md, "Drive") or remove the map',
    ]);
  });
});

describe("the runner decides the result", () => {
  /** Runs the scratch copy of `drive.mjs <name>`; returns exit code, stdout, stderr. */
  function drive(dir, name) {
    const result = spawnSync(process.execPath, [join(dir, "scripts/drive.mjs"), name], {
      encoding: "utf8",
    });
    return { code: result.status, stdout: result.stdout, stderr: result.stderr };
  }

  /** A driver whose top-level code makes a temp dir, then runs `tail`; no `drive()`. */
  const atImport = (tail) =>
    `import { makeTempDir } from "../scripts/drive.mjs";\nconsole.log("dir " + makeTempDir());\n` +
    `${tail}\nexport const fixtures = [];\n`;
  const ended = "✖ drivers/probe.mjs ended the process before drive() settled";
  const noDrive = "drivers/probe.mjs: the default export must be the function drive()";

  test.each([
    ["exits", "process.exit(0);", ended, "✖ a driver ended the process before doctor finished"],
    [
      "never settles",
      "await new Promise(() => {});",
      ended,
      "✖ a driver ended the process before doctor finished",
    ],
    ["exports no drive()", "", `✖ ${noDrive}`, `✖ ${noDrive}`],
  ])(
    "P13: a driver that %s at import: drive and doctor exit 1, temp dir removed",
    (_, tail, driveText, doctorText) => {
      const { dir } = skill({ "drivers/probe.mjs": atImport(tail) });
      for (const [command, text] of [
        ["probe", driveText],
        ["doctor", doctorText],
      ]) {
        const result = drive(dir, command);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain(text);
        expect(result.stdout).not.toContain(": ok");
        expect(result.stdout).not.toContain("doctor: ready");
        expect(leftDir(result.stdout)).not.toBe("");
        expect(existsSync(leftDir(result.stdout))).toBe(false);
      }
    },
  );

  test("P13: list exits 1 when drivers/ is missing, empty, or no folder", () => {
    const { dir } = skill({ "elsewhere/a.mjs": driver() });
    const noDriver = { code: 1, stdout: "", stderr: "✖ drivers/ holds no driver\n" };
    expect(drive(dir, "list")).toEqual(noDriver);
    mkdirSync(join(dir, "drivers"));
    writeFileSync(join(dir, "drivers/notes.txt"), "");
    expect(drive(dir, "list")).toEqual(noDriver);
    rmSync(join(dir, "drivers"), { recursive: true });
    symlinkSync("elsewhere", join(dir, "drivers"));
    expect(drive(dir, "list")).toEqual({
      code: 1,
      stdout: "",
      stderr: "✖ drivers/ is a symlink or a file, not a folder\n",
    });
  });

  const leaving = (tail) =>
    `import { DriveFailure, makeTempDir } from "../scripts/drive.mjs";\nexport const fixtures = [];\n` +
    `export default async function drive() {\n  console.log("dir " + makeTempDir());\n  ${tail}\n}\n`;
  const leftDir = (stdout) => /^dir (.+)$/m.exec(stdout)?.[1] ?? "";

  test.each([
    ["resolves", "", 0, "drive resolves: ok\n"],
    ["throws", 'throw new Error("boom");', 1, "✖ drivers/throws.mjs threw: Error: boom"],
    ["fails", 'await null;\n  throw new DriveFailure("late");', 1, "✖ late\n"],
    [
      "exits",
      "process.exit(0);",
      1,
      "✖ drivers/exits.mjs ended the process before drive() settled",
    ],
    [
      "hangs",
      "await new Promise(() => {});",
      1,
      "✖ drivers/hangs.mjs ended the process before drive() settled",
    ],
  ])("P13: a driver that %s: exit %i, temp dir removed", (name, tail, code, text) => {
    const { dir } = skill({ [`drivers/${name}.mjs`]: leaving(tail) });
    const result = drive(dir, name);
    expect(result.code).toBe(code);
    expect(result.stdout + result.stderr).toContain(text);
    if (code !== 0) expect(result.stdout).not.toContain(": ok");
    expect(leftDir(result.stdout)).not.toBe("");
    expect(existsSync(leftDir(result.stdout))).toBe(false);
  });
});
