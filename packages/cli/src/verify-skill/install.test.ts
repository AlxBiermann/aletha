import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { installGenerator } from "./install.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const TEMPLATE = join(import.meta.dirname, "template/create-verification-skill");
const TARGET = ".agents/skills/create-verification-skill";
/** The files every generator has; a later reference file (one per framework) adds to them. */
const CORE_FILES = ["SKILL.md", "references/no-driver.md", "references/web.md"];

function aletha(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: "utf8" });
  return { code: result.status, out: result.stdout + result.stderr };
}

const temps: string[] = [];

/** An empty temp folder, removed after the test. */
function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "aletha-verify-install-"));
  temps.push(dir);
  return dir;
}

/** A template folder holding `files` (path → content). */
function template(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

/** Every file under `dir`, relative to it and sorted. */
function filesOf(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice(dir.length + 1))
    .sort();
}

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("aletha verify install", () => {
  it("copies the template into the root and reports the files it wrote", () => {
    const root = tempDir();
    const files = filesOf(TEMPLATE);
    expect(files).toEqual(expect.arrayContaining(CORE_FILES));
    expect(aletha(REPO_ROOT, "verify", "install", "--root", root)).toEqual({
      code: 0,
      out: `installed: ${TARGET} (${String(files.length)} files)\n`,
    });
    expect(filesOf(join(root, TARGET))).toEqual(files);
    for (const file of files) {
      expect(readFileSync(join(root, TARGET, file), "utf8")).toBe(
        readFileSync(join(TEMPLATE, file), "utf8"),
      );
    }
  });

  it("installs into the working directory by default, beside the skills that are there", () => {
    const root = tempDir();
    mkdirSync(join(root, ".agents/skills/other"), { recursive: true });
    writeFileSync(join(root, ".agents/skills/other/SKILL.md"), "kept\n");
    expect(aletha(root, "verify", "install").code).toBe(0);
    expect(filesOf(join(root, ".agents/skills"))).toEqual([
      ...filesOf(TEMPLATE).map((file) => `create-verification-skill/${file}`),
      "other/SKILL.md",
    ]);
  });

  it("refuses an existing folder and writes nothing", () => {
    const root = tempDir();
    mkdirSync(join(root, TARGET), { recursive: true });
    writeFileSync(join(root, TARGET, "SKILL.md"), "mine\n");
    expect(aletha(REPO_ROOT, "verify", "install", "--root", root)).toEqual({
      code: 1,
      out: `verify install: ${TARGET} already exists; nothing written (remove it to install the generator again)\n`,
    });
    expect(filesOf(root)).toEqual([`${TARGET}/SKILL.md`]);
    expect(readFileSync(join(root, TARGET, "SKILL.md"), "utf8")).toBe("mine\n");
  });

  it("refuses a file or a link of the generator's name, also one that does not resolve", () => {
    const asFile = tempDir();
    mkdirSync(join(asFile, ".agents/skills"), { recursive: true });
    writeFileSync(join(asFile, TARGET), "a file\n");
    expect(installGenerator(asFile).ok).toBe(false);
    expect(readFileSync(join(asFile, TARGET), "utf8")).toBe("a file\n");

    const asLink = tempDir();
    mkdirSync(join(asLink, ".agents/skills"), { recursive: true });
    symlinkSync("gone", join(asLink, TARGET));
    expect(installGenerator(asLink)).toEqual({
      ok: false,
      refusal: `${TARGET} already exists; nothing written (remove it to install the generator again)`,
    });
    expect(lstatSync(join(asLink, TARGET)).isSymbolicLink()).toBe(true);
    expect(existsSync(join(asLink, ".agents/skills/gone"))).toBe(false);
  });

  it("refuses a root that is no folder and creates nothing there", () => {
    const parent = tempDir();
    writeFileSync(join(parent, "file"), "");
    for (const [root, problem] of [
      ["nope", "no such folder"],
      ["file", "not a folder"],
    ] as const) {
      expect(aletha(parent, "verify", "install", "--root", root)).toEqual({
        code: 1,
        out: `verify install: --root ${root}: ${problem}\n`,
      });
    }
    expect(readdirSync(parent)).toEqual(["file"]);
  });

  it("reports a skills folder it cannot create as one line", () => {
    const root = tempDir();
    writeFileSync(join(root, ".agents"), "a file where the folder belongs\n");
    const { code, out } = aletha(REPO_ROOT, "verify", "install", "--root", root);
    expect(code).toBe(1);
    expect(out).toMatch(/^verify install: cannot install \.agents\/skills\/[a-z-]+: [^\n]+\n$/);
    expect(readdirSync(root)).toEqual([".agents"]);
  });
});

describe("installGenerator", () => {
  it("refuses a template folder that is missing or holds no SKILL.md, before it writes", () => {
    const root = tempDir();
    const missing = join(tempDir(), "template");
    const empty = template({ "references/web.md": "web\n" });
    for (const dir of [missing, empty]) {
      expect(installGenerator(root, dir)).toEqual({
        ok: false,
        refusal: `no template at ${dir}: this build of aletha does not carry the generator skill; run aletha from its sources`,
      });
    }
    expect(readdirSync(root)).toEqual([]);
  });

  it("copies nested files and leaves dotfiles and links of the template behind", () => {
    const root = tempDir();
    const source = template({
      "SKILL.md": "skill\n",
      "references/deep/next.md": "next\n",
      ".DS_Store": "finder\n",
      "references/.hidden/note.md": "hidden\n",
    });
    symlinkSync("SKILL.md", join(source, "LINK.md"));
    expect(installGenerator(root, source)).toEqual({
      ok: true,
      files: ["SKILL.md", "references/deep/next.md"],
    });
    expect(filesOf(join(root, TARGET))).toEqual(["SKILL.md", "references/deep/next.md"]);
    expect(readdirSync(join(root, TARGET)).sort()).toEqual(["SKILL.md", "references"]);
  });

  // The superuser reads every file, so the copy below would not fail.
  it.skipIf(userInfo().uid === 0)(
    "removes what it wrote when a file cannot be copied, so a second run can succeed",
    () => {
      const root = tempDir();
      const source = template({ "SKILL.md": "skill\n", "references/web.md": "web\n" });
      chmodSync(join(source, "references/web.md"), 0o000);
      expect(() => installGenerator(root, source)).toThrow(/EACCES/);
      expect(readdirSync(join(root, ".agents/skills"))).toEqual([]);
      chmodSync(join(source, "references/web.md"), 0o644);
      expect(installGenerator(root, source).ok).toBe(true);
    },
  );
});
