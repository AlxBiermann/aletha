import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newCommand } from "./new.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const TEMPLATE = join(import.meta.dirname, "template/verify-app");
const FIXTURE = join(REPO_ROOT, "fixtures/verify-skill/verify-ok");
const SKILL = ".agents/skills/verify-demo";
const NOT_WRITTEN = "app.mjs is not written yet: write doctor and launch for this app";

function aletha(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

const temps: string[] = [];

/** An empty temp folder, the root of an app's repository; removed after the test. */
function appRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-verify-new-"));
  temps.push(dir);
  return dir;
}

/** Every entry under `dir`, sorted, folders with a trailing slash. */
function tree(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .map((entry) => {
      const path = join(entry.parentPath, entry.name).slice(dir.length + 1);
      return entry.isDirectory() ? `${path}/` : path;
    })
    .sort();
}

/** A root with a fresh `verify-demo` skeleton; returns the root. */
function scaffolded(): string {
  const root = appRoot();
  expect(aletha(root, "verify", "new", "demo")).toEqual({
    code: 0,
    out: `created: ${SKILL} (3 files)\n`,
  });
  return root;
}

/** What the generator does to a skeleton, by hand: the placeholders written out, features added. */
function fillIn(root: string, features: readonly string[]): void {
  const skill = join(root, SKILL, "SKILL.md");
  writeFileSync(skill, readFileSync(skill, "utf8").replaceAll(/[<>]/g, ""));
  for (const id of features) {
    cpSync(join(FIXTURE, "features/counter.md"), join(root, SKILL, `features/${id}.md`));
    cpSync(join(FIXTURE, "drivers/counter.mjs"), join(root, SKILL, `drivers/${id}.mjs`));
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the template", () => {
  it("holds no file with a code extension: app.mjs is stored as app.mjs.txt", () => {
    expect(tree(TEMPLATE)).toEqual(["SKILL.md", "app.mjs.txt", "features/", "features/README.md"]);
  });
});

describe("aletha verify new", () => {
  it("writes the skeleton into the working directory's skills folder, app.mjs under its name", () => {
    const root = scaffolded();
    expect(tree(join(root, SKILL))).toEqual([
      "SKILL.md",
      "app.mjs",
      "drivers/",
      "features/",
      "features/README.md",
    ]);
    const skill = readFileSync(join(root, SKILL, "SKILL.md"), "utf8");
    expect(skill.split("\n").slice(0, 2)).toEqual(["---", "name: verify-demo"]);
    expect(skill).toContain("\n# Verify demo\n");
    expect(skill).not.toContain("<app>");
    expect(readFileSync(join(root, SKILL, "features/README.md"), "utf8")).toBe(
      readFileSync(join(TEMPLATE, "features/README.md"), "utf8"),
    );
    expect(readFileSync(join(root, SKILL, "app.mjs"), "utf8")).toBe(
      readFileSync(join(TEMPLATE, "app.mjs.txt"), "utf8").replaceAll("<app>", "demo"),
    );
  });

  it("writes into --root and names the folder relative to it", () => {
    const parent = appRoot();
    mkdirSync(join(parent, "app"));
    expect(aletha(parent, "verify", "new", "my-app2", "--root", "app")).toEqual({
      code: 0,
      out: "created: .agents/skills/verify-my-app2 (3 files)\n",
    });
    expect(tree(parent)).toContain("app/.agents/skills/verify-my-app2/app.mjs");
  });

  it("writes an app.mjs that loads and whose doctor and launch say they are not written", async () => {
    const root = scaffolded();
    // The module is the file the command just wrote, so only a runtime import can load it.
    const app = (await import(pathToFileURL(join(root, SKILL, "app.mjs")).href)) as {
      doctor: (ctx: unknown) => void;
      launch: (ctx: unknown) => Promise<unknown>;
    };
    const ctx = {
      fail(message: string): never {
        throw new Error(message);
      },
    };
    expect(() => {
      app.doctor(ctx);
    }).toThrow(NOT_WRITTEN);
    await expect(app.launch(ctx)).rejects.toThrow(NOT_WRITTEN);
  });

  it("writes a draft: verify lint names the missing map and every placeholder", () => {
    const root = scaffolded();
    const { code, out } = aletha(root, "verify", "lint", SKILL);
    const lines = out.trimEnd().split("\n");
    expect(code).toBe(1);
    expect(lines[0]).toBe(
      `${SKILL}/features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs`,
    );
    // The description and one line in each of the six sections.
    expect(lines.slice(1, -1).map((line) => line.replace(/^(\S+ placeholder) .*$/, "$1"))).toEqual(
      [3, 13, 17, 26, 33, 40, 46].map((line) => `${SKILL}/SKILL.md:${String(line)} placeholder`),
    );
    expect(lines.at(-1)).toBe("verify lint: 8 finding(s) in verify-demo");
  });

  it("gives a skeleton that, filled in, keeps the contract as a draft and lists its maps", () => {
    const root = scaffolded();
    fillIn(root, ["counter", "second"]);
    expect(aletha(root, "verify", "lint", SKILL)).toEqual({
      code: 0,
      out: "verify lint ok: verify-demo (2 feature(s), 0 verified)\n",
    });
    expect(aletha(root, "verify", "list")).toEqual({
      code: 0,
      out: "counter\tdraft\nsecond\tdraft\n",
    });
    expect(aletha(root, "verify", "lint", SKILL, "--require-verified")).toEqual({
      code: 1,
      out: "verify lint: verify-demo is a draft: no feature has a recorded passing run; run aletha verify drive <feature> --record (features: counter, second)\n",
    });
  });

  it.each(["Not_Kebab", "Demo", "a--b", "-a", "a-", "a.b", "a/b", "a".repeat(58)])(
    "refuses the app name %s and writes nothing",
    (app) => {
      const root = appRoot();
      expect(aletha(root, "verify", "new", "--", app)).toEqual({
        code: 1,
        out: `verify new: "${app}" is no app name: kebab-case of lowercase letters and digits, at most 57 characters (the skill is verify-<app>)\n`,
      });
      expect(tree(root)).toEqual([]);
    },
  );

  it("takes the longest name a skill may have", () => {
    const root = appRoot();
    const app = "a".repeat(57);
    expect(aletha(root, "verify", "new", app).out).toBe(
      `created: .agents/skills/verify-${app} (3 files)\n`,
    );
  });

  it("refuses a folder that exists and leaves it as it is", () => {
    const root = scaffolded();
    writeFileSync(join(root, SKILL, "SKILL.md"), "mine\n");
    const before = tree(root);
    expect(aletha(root, "verify", "new", "demo")).toEqual({
      code: 1,
      out: `verify new: ${SKILL} already exists; nothing written (remove the folder or pick another name)\n`,
    });
    expect(tree(root)).toEqual(before);
    expect(readFileSync(join(root, SKILL, "SKILL.md"), "utf8")).toBe("mine\n");
  });

  it("refuses a name a broken symlink holds", () => {
    const root = appRoot();
    mkdirSync(join(root, ".agents/skills"), { recursive: true });
    symlinkSync("gone", join(root, SKILL));
    expect(aletha(root, "verify", "new", "demo").code).toBe(1);
    expect(tree(root)).toEqual([".agents/", ".agents/skills/", SKILL]);
  });

  it.each(["nope", "file/below"])("refuses the missing root %s", (dir) => {
    const root = appRoot();
    writeFileSync(join(root, "file"), "");
    expect(aletha(root, "verify", "new", "demo", "--root", dir)).toEqual({
      code: 1,
      out: `verify new: --root ${dir}: no such folder\n`,
    });
    expect(tree(root)).toEqual(["file"]);
  });

  it("refuses with one line when a file is where the skills folder belongs", () => {
    const root = appRoot();
    writeFileSync(join(root, ".agents"), "");
    const { code, out } = aletha(root, "verify", "new", "demo");
    expect(code).toBe(1);
    expect(out).toMatch(/^verify new: cannot write \.agents\/skills\/verify-demo: ENOTDIR.*\n$/);
    expect(tree(root)).toEqual([".agents"]);
  });

  /** `verify new demo --root <root>` in this process with another template; what it printed as errors. */
  async function withTemplate(templateDir: string, root: string): Promise<string[]> {
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    });
    await newCommand(templateDir).parseAsync(["demo", "--root", root], { from: "user" });
    return errors;
  }

  it("refuses a build without the template, as the bundle is, and writes nothing", async () => {
    const root = appRoot();
    const missing = join(root, "template/verify-app");
    expect(await withTemplate(missing, root)).toEqual([
      `verify new: no template at ${missing}: this build of aletha does not carry it; run aletha from its sources`,
    ]);
    expect(process.exitCode).toBe(1);
    expect(tree(root)).toEqual([]);
  });

  it("refuses an empty template folder and writes nothing", async () => {
    const root = appRoot();
    const empty = appRoot();
    mkdirSync(join(empty, "features"));
    expect(await withTemplate(empty, root)).toEqual([
      `verify new: no template at ${empty}: this build of aletha does not carry it; run aletha from its sources`,
    ]);
    expect(process.exitCode).toBe(1);
    expect(tree(root)).toEqual([]);
  });

  it("removes what it wrote when a write fails, so a second try is not refused", async () => {
    const root = appRoot();
    const template = appRoot();
    writeFileSync(join(template, "SKILL.md"), "# <app>\n");
    // A file where the command makes the drivers folder: the last step fails after a file is written.
    writeFileSync(join(template, "drivers"), "");
    const errors = await withTemplate(template, root);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^verify new: cannot write \.agents\/skills\/verify-demo: EEXIST/);
    expect(process.exitCode).toBe(1);
    expect(tree(root)).toEqual([]);
  });
});
