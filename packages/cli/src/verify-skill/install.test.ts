import {
  chmodSync,
  cpSync,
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
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Verifier } from "@aletha/core";
import { verifier as angular } from "@aletha/verify-angular";
import { verifier as electron } from "@aletha/verify-electron";
import { verifier as next } from "@aletha/verify-next";
import { verifier as spring } from "@aletha/verify-spring";
import { GENERATOR_FILES, runCli } from "../testing/index.ts";
import { GENERATOR, generatorTemplate, installSkill } from "./install.ts";
import { VERIFIERS } from "./verifiers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const TEMPLATE = join(import.meta.dirname, "template/create-verification-skill");
const TARGET = ".agents/skills/create-verification-skill";
/** The files every generator has; a later reference file (one per framework) adds to them. */
const CORE_FILES = ["SKILL.md", "references/no-driver.md", "references/web.md"];

function aletha(cwd: string, ...args: string[]) {
  const result = runCli(args, { cwd });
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
  it("copies the template and the bundled verifiers' references into the root and reports the files", () => {
    const root = tempDir();
    const generator = generatorTemplate();
    const files = generator.map(({ path }) => path);
    expect(files).toEqual(expect.arrayContaining(CORE_FILES));
    expect(aletha(REPO_ROOT, "verify", "install", "--root", root)).toEqual({
      code: 0,
      out: `installed: ${TARGET} (${String(files.length)} files)\n`,
    });
    expect(filesOf(join(root, TARGET))).toEqual(files);
    for (const { path, bytes } of generator) {
      expect(readFileSync(join(root, TARGET, path))).toEqual(bytes);
    }
  });

  it("installs into the working directory by default, beside the skills that are there", () => {
    const root = tempDir();
    mkdirSync(join(root, ".agents/skills/other"), { recursive: true });
    writeFileSync(join(root, ".agents/skills/other/SKILL.md"), "kept\n");
    expect(aletha(root, "verify", "install").code).toBe(0);
    expect(filesOf(join(root, ".agents/skills"))).toEqual([
      ...generatorTemplate().map(({ path }) => `create-verification-skill/${path}`),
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
    expect(installSkill(asFile, GENERATOR).ok).toBe(false);
    expect(readFileSync(join(asFile, TARGET), "utf8")).toBe("a file\n");

    const asLink = tempDir();
    mkdirSync(join(asLink, ".agents/skills"), { recursive: true });
    symlinkSync("gone", join(asLink, TARGET));
    expect(installSkill(asLink, GENERATOR)).toEqual({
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

describe("installSkill", () => {
  it("installs a task skill with its own references only and refuses to replace it", () => {
    const root = tempDir();
    const target = join(root, ".agents/skills/work-task");
    const files = [
      "SKILL.md",
      "references/bugfix.md",
      "references/chore.md",
      "references/feature.md",
    ];
    expect(installSkill(root, "work-task")).toEqual({ ok: true, files });
    expect(filesOf(target)).toEqual(files);
    writeFileSync(join(target, "references/chore.md"), "mine\n");
    expect(installSkill(root, "work-task")).toEqual({
      ok: false,
      refusal:
        ".agents/skills/work-task already exists; nothing written (remove it to install the work-task skill again)",
    });
    expect(readFileSync(join(target, "references/chore.md"), "utf8")).toBe("mine\n");
  });

  it("refuses a template folder that is missing or holds no SKILL.md, before it writes", () => {
    const root = tempDir();
    const missing = join(tempDir(), "template");
    const empty = template({ "references/web.md": "web\n" });
    for (const dir of [missing, empty]) {
      expect(installSkill(root, GENERATOR, { template: dir })).toEqual({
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
    expect(installSkill(root, GENERATOR, { template: source, verifiers: [] })).toEqual({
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
      expect(() => installSkill(root, GENERATOR, { template: source })).toThrow(/EACCES/);
      expect(readdirSync(join(root, ".agents/skills"))).toEqual([]);
      chmodSync(join(source, "references/web.md"), 0o644);
      expect(installSkill(root, GENERATOR, { template: source }).ok).toBe(true);
    },
  );
});

/** A verifier whose reference is a title and one line, `é` included to check the UTF-8 bytes. */
function verifier(id: Verifier["id"]): Verifier {
  return { id, reference: `# ${id}\n\nWhat differs for ${id}: é.\n` };
}

describe("verifier references", () => {
  it("installs the reference of each verifier as references/<id>.md, byte for byte", () => {
    const root = tempDir();
    const source = template({ "SKILL.md": "skill\n", "references/web.md": "web\n" });
    const verifiers = [verifier("vue"), verifier("angular")];
    const files = ["SKILL.md", "references/angular.md", "references/vue.md", "references/web.md"];
    expect(installSkill(root, GENERATOR, { template: source, verifiers })).toEqual({
      ok: true,
      files,
    });
    expect(filesOf(join(root, TARGET))).toEqual(files);
    for (const { id, reference } of verifiers) {
      expect(readFileSync(join(root, TARGET, `references/${id}.md`))).toEqual(
        Buffer.from(reference, "utf8"),
      );
    }
  });

  it("lists the verifier references among the generator's files, sorted, with their bytes", () => {
    const listed = generatorTemplate([verifier("solid")]);
    expect(listed.map(({ path }) => path)).toEqual(
      [...filesOf(TEMPLATE), "references/solid.md"].sort(),
    );
    expect(listed.find(({ path }) => path === "references/solid.md")?.bytes).toEqual(
      Buffer.from(verifier("solid").reference, "utf8"),
    );
    expect(listed.find(({ path }) => path === "SKILL.md")?.bytes).toEqual(
      readFileSync(join(TEMPLATE, "SKILL.md")),
    );
  });

  it("refuses a verifier whose reference is a template file, one line per problem, and writes nothing", () => {
    const root = tempDir();
    const source = template({ "SKILL.md": "skill\n", "references/vue.md": "vue\n" });
    const verifiers = [verifier("vue"), verifier("nuxt"), verifier("nuxt")];
    expect(installSkill(root, GENERATOR, { template: source, verifiers })).toEqual({
      ok: false,
      refusal: [
        "verifier vue: references/vue.md is also a file of the generator template; nothing written",
        "verifier nuxt is listed twice; nothing written",
      ].join("\n"),
    });
    expect(readdirSync(root)).toEqual([]);
    expect(() => generatorTemplate([verifier("vue"), verifier("vue")])).toThrow(
      "verifier vue is listed twice",
    );
  });

  it("the bundled verifiers fit the template: init, update and install list the same files", () => {
    expect(generatorTemplate().map(({ path }) => path)).toEqual(
      [...filesOf(TEMPLATE), ...VERIFIERS.map(({ id }) => `references/${id}.md`)].sort(),
    );
  });
});

describe("the Angular reference (#1146)", () => {
  /** The generator's files below its folder, from the list `init` and `update` are held to. */
  const expected = GENERATOR_FILES.map((path) => path.slice(TARGET.length + 1));
  /** The names its `references/` holds, from the same list: a second one by hand went stale (#1174). */
  const references = expected
    .filter((path) => path.startsWith("references/"))
    .map((path) => path.slice("references/".length))
    .sort();
  /** The packages' own entries, not the registry under test. */
  const packages = new Map(
    [angular, electron, next, spring].map(({ id, reference }) => [
      `references/${id}.md`,
      reference,
    ]),
  );

  it("installs the same generator with Angular in empty and mixed roots", () => {
    expect(existsSync(join(TEMPLATE, "references/angular.md"))).toBe(false);
    expect(references).toContain("angular.md");
    expect(expected).toEqual(expect.arrayContaining([...packages.keys()]));
    const mixed = template({
      "angular.json": "{}\n",
      "package.json": `${JSON.stringify({ dependencies: { "@angular/core": "22.3.2", electron: "40.0.0" } })}\n`,
      "pom.xml": "<project/>\n",
    });
    expect(aletha(mixed, "init", "detect").out).toMatch(
      /^stack: electron, angular\b[\s\S]*^build tools: maven\b/m,
    );
    for (const root of [tempDir(), mixed]) {
      const before = filesOf(root);
      expect(aletha(REPO_ROOT, "verify", "install", "--root", root)).toEqual({
        code: 0,
        out: `installed: ${TARGET} (${String(expected.length)} files)\n`,
      });
      expect(filesOf(root)).toEqual([...expected.map((path) => `${TARGET}/${path}`), ...before]);
      expect(readdirSync(join(root, TARGET, "references")).sort()).toEqual(references);
      for (const path of expected) {
        const reference = packages.get(path);
        expect(readFileSync(join(root, TARGET, path)), path).toEqual(
          reference === undefined
            ? readFileSync(join(TEMPLATE, path))
            : Buffer.from(reference, "utf8"),
        );
      }
    }
  });

  it("refuses an Angular reference collision with the template and a doubled entry, writing nothing", () => {
    const root = tempDir();
    const collides = tempDir();
    cpSync(TEMPLATE, collides, { recursive: true });
    writeFileSync(join(collides, "references/angular.md"), "# Angular\n");
    expect(installSkill(root, GENERATOR, { template: collides })).toEqual({
      ok: false,
      refusal:
        "verifier angular: references/angular.md is also a file of the generator template; nothing written",
    });
    expect(readdirSync(root)).toEqual([]);

    const twice = [angular, angular];
    expect(() => generatorTemplate(twice)).toThrow(new Error("verifier angular is listed twice"));
    expect(installSkill(root, GENERATOR, { verifiers: twice })).toEqual({
      ok: false,
      refusal: "verifier angular is listed twice; nothing written",
    });
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("aletha verify install with bundled verifiers it refuses", () => {
  afterEach(() => {
    vi.doUnmock("./verifiers.ts");
    vi.resetModules();
    vi.restoreAllMocks();
    process.exitCode = undefined;
  });

  it("prints one prefixed line per problem, before the root is checked, and writes nothing", async () => {
    const invalid: Verifier = { id: "vue", reference: "no title\n" };
    vi.doMock("./verifiers.ts", () => ({
      VERIFIERS: [invalid, verifier("solid"), verifier("solid")],
    }));
    // A fresh install.ts, loaded after the mock: the static import above holds the real list.
    vi.resetModules();
    const { installCommand } = await import("./install.ts");
    const errors: string[] = [];
    vi.spyOn(console, "error").mockImplementation((line: string) => errors.push(line));
    const parent = tempDir();
    await installCommand().parseAsync(["--root", join(parent, "nope")], { from: "user" });
    expect(process.exitCode).toBe(1);
    expect(errors).toEqual([
      "verify install: verifier vue: reference: the first line is not a title `# <title>`; nothing written",
      "verify install: verifier vue: references/vue.md is also a file of the generator template; nothing written",
      "verify install: verifier solid is listed twice; nothing written",
    ]);
    expect(readdirSync(parent)).toEqual([]);
  });
});
