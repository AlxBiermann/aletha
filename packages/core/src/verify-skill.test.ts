import { describe, expect, it } from "vitest";
import { lintFeatureMap, lintSkill, lintVerifySkill, verifySkillTextFiles } from "./index.ts";
import type { VerifySkillEntry, VerifySkillInput } from "./index.ts";

const SKILL_MD = [
  "---",
  "name: verify-web",
  "description: Drive the web app end to end. Use when verifying a change to it.",
  "---",
  "",
  "# Verify the web app",
  "",
  "## Launch",
  "",
  "`app.mjs` starts the app.",
  "",
  "### Ports",
  "",
  "Port 0, so two runs fit side by side.",
  "",
  "## Doctor",
  "",
  "Run `aletha verify doctor`.",
  "",
  "## Drive",
  "",
  "Run `aletha verify drive <feature>`.",
  "",
  "## Evidence",
  "",
  "Capture the drive with `aletha evidence run`.",
  "",
  "## Cleanup",
  "",
  "Run `aletha verify cleanup`.",
  "",
  "## Helpers",
  "",
  "`aletha verify list`.",
].join("\n");

const README = [
  "# Feature map",
  "",
  "This folder is the list. Each map `features/<id>.md` has a driver `drivers/<id>.mjs`.",
  "",
  "## Adding a feature",
  "",
  "Add the map and its driver.",
].join("\n");

const MAP = [
  "---",
  "covers:",
  '  - "src/**"',
  "last_verified: 2026-11-24",
  "status: draft",
  "---",
  "",
  "# login",
  "",
  "## Sub-features",
  "",
  "- Signs in.",
  "",
  "## How to get to it (user POV)",
  "",
  "Open the start page.",
  "",
  "## Driving it with aletha verify",
  "",
  "`aletha verify drive login`.",
  "",
  "## Gotchas",
  "",
  "- None so far.",
].join("\n");

const files = (...paths: string[]): VerifySkillEntry[] =>
  paths.map((path) => ({ path, kind: "file" as const }));

/** A valid `verify-web` skill with the feature `login`; `change` edits its parts. */
function skill(change: Partial<VerifySkillInput> = {}): VerifySkillInput {
  return {
    folder: "verify-web",
    entries: [
      ...files("SKILL.md", "app.mjs"),
      { path: "drivers", kind: "dir" },
      ...files("drivers/login.mjs"),
      { path: "features", kind: "dir" },
      ...files("features/README.md", "features/login.md"),
    ],
    texts: { "SKILL.md": SKILL_MD, "features/README.md": README, "features/login.md": MAP },
    ...change,
  };
}

function withTexts(texts: Record<string, string>): VerifySkillInput {
  return skill({ texts: { ...skill().texts, ...texts } });
}

function withEntries(change: (entries: VerifySkillEntry[]) => VerifySkillEntry[]) {
  return skill({ entries: change([...skill().entries]) });
}

const lines = (input: VerifySkillInput) =>
  lintVerifySkill(input).findings.map(
    (f) => `${f.file}${f.line === null ? ":" : `:${String(f.line)}`} ${f.message}`,
  );

describe("lintVerifySkill", () => {
  it("accepts a skill that keeps the contract and lists its features", () => {
    expect(lintVerifySkill(skill())).toEqual({
      name: "verify-web",
      features: [
        { id: "login", map: "features/login.md", driver: "drivers/login.mjs", status: "draft" },
      ],
      findings: [],
    });
  });

  it("gives each feature its map's status, null when the map holds no valid one", () => {
    const stale = MAP.replace("status: draft", "status: stale");
    expect(lintVerifySkill(withTexts({ "features/login.md": stale })).features[0]?.status).toBe(
      "stale",
    );
    const bad = MAP.replace("status: draft", "status: done");
    const lint = lintVerifySkill(withTexts({ "features/login.md": bad }));
    expect(lint.features[0]?.status).toBeNull();
    expect(lint.findings.map((f) => f.file)).toEqual(["features/login.md"]);
  });

  it("names the texts it needs: SKILL.md, the README and every map that is a file", () => {
    const entries = [
      ...skill().entries,
      ...files("features/login.run.json", "references/web.md"),
      { path: "features/linked.md", kind: "symlink", target: "login.md", outside: false } as const,
    ];
    expect(verifySkillTextFiles(entries)).toEqual([
      "SKILL.md",
      "features/README.md",
      "features/login.md",
    ]);
  });

  it("refuses a missing, an empty and an unexpected section of SKILL.md", () => {
    const text = SKILL_MD.replace("## Cleanup\n\nRun `aletha verify cleanup`.\n\n", "")
      .replace("## Doctor", "## Usage")
      .replace("Run `aletha verify drive <feature>`.", "");
    expect(lines(withTexts({ "SKILL.md": text }))).toEqual([
      'SKILL.md:16 unexpected section "## Usage"; a verify skill\'s SKILL.md has exactly "## Launch", "## Doctor", "## Drive", "## Evidence", "## Cleanup", "## Helpers"',
      'SKILL.md:20 empty section "## Drive"',
      'SKILL.md:20 missing section "## Doctor"',
      'SKILL.md:28 missing section "## Cleanup"',
    ]);
  });

  it("refuses a placeholder outside inline code with the feature-map message", () => {
    const text = `${SKILL_MD}\nStart it with <command>, TODO.\n`;
    expect(lines(withTexts({ "SKILL.md": text }))).toEqual([
      'SKILL.md:35 placeholder "<command>"',
      'SKILL.md:35 placeholder "TODO"',
    ]);
  });

  it("refuses a name that differs from the folder, a bad name and a description without Use when", () => {
    expect(lines(skill({ folder: "verify-shop" }))).toEqual([
      'SKILL.md:2 `name` "verify-web" must equal the folder name "verify-shop"',
    ]);
    const text = SKILL_MD.replace("name: verify-web", "name: web").replace("Use when", "For");
    expect(lines(skill({ folder: "web", texts: { ...skill().texts, "SKILL.md": text } }))).toEqual([
      'SKILL.md:2 `name` "web" must match ^verify-[a-z0-9]+(-[a-z0-9]+)*$: verify- and the app name',
      'SKILL.md:3 `description` must say when to use the skill ("Use when …")',
    ]);
    const upper = SKILL_MD.replace("name: verify-web", "name: Verify_Web");
    expect(
      lines(skill({ folder: "Verify_Web", texts: { ...skill().texts, "SKILL.md": upper } })),
    ).toEqual(['SKILL.md:2 `name` "Verify_Web" must be lowercase kebab-case (a-z, 0-9, -)']);
    const missing = SKILL_MD.replace("name: verify-web\n", "");
    expect(lines(withTexts({ "SKILL.md": missing }))).toEqual([
      'SKILL.md:1 frontmatter needs `name` (equal to the folder name "verify-web")',
    ]);
    const long = `verify-${"a".repeat(58)}`;
    const longText = SKILL_MD.replace("name: verify-web", `name: ${long}`);
    expect(
      lines(skill({ folder: long, texts: { ...skill().texts, "SKILL.md": longText } })),
    ).toEqual(["SKILL.md:2 `name` has 65 characters, at most 64 allowed"]);
  });

  it("keeps the name and description rules first within their line", () => {
    const text = SKILL_MD.replace("name: verify-web", "name: web").replace(
      "Use when verifying a change to it.",
      "For <app>, TODO.",
    );
    const texts = { ...skill().texts, "SKILL.md": text };
    expect(lines(skill({ folder: "verify-shop", texts }))).toEqual([
      'SKILL.md:2 `name` "web" must match ^verify-[a-z0-9]+(-[a-z0-9]+)*$: verify- and the app name',
      'SKILL.md:2 `name` "web" must equal the folder name "verify-shop"',
      'SKILL.md:3 `description` must say when to use the skill ("Use when …")',
      'SKILL.md:3 placeholder "<app>"',
      'SKILL.md:3 placeholder "TODO"',
    ]);
  });

  it("refuses an empty description and one over 1024 characters", () => {
    const empty = SKILL_MD.replace(/description: .*/, 'description: ""');
    const long = SKILL_MD.replace("Use when", `${"x".repeat(1020)} Use when`);
    expect(lines(withTexts({ "SKILL.md": empty }))).toEqual([
      "SKILL.md:3 frontmatter needs a single-line `description` (1-1024 characters)",
    ]);
    expect(lines(withTexts({ "SKILL.md": long }))).toEqual([
      "SKILL.md:3 `description` has 1085 characters, at most 1024 allowed",
    ]);
  });

  it("prints the rule text of `skills lint` for the same name or description defect", () => {
    const defects: [string, string][] = [
      ["verify-shop", SKILL_MD],
      ["Verify_Web", SKILL_MD.replace("name: verify-web", "name: Verify_Web")],
      ["verify-web", SKILL_MD.replace("Use when", "For")],
      ["verify-web", SKILL_MD.replace(/description: .*/, 'description: ""')],
      ["verify-web", SKILL_MD.replace("Use when", `${"x".repeat(1020)} Use when`)],
      [
        `verify-${"a".repeat(58)}`,
        SKILL_MD.replace("name: verify-web", `name: verify-${"a".repeat(58)}`),
      ],
    ];
    for (const [folder, text] of defects) {
      const verify = lintVerifySkill(
        skill({ folder, texts: { ...skill().texts, "SKILL.md": text } }),
      );
      const rules = lintSkill({ folder, text }).map(({ message }) => message);
      expect(rules).toHaveLength(1);
      expect(verify.findings.map(({ message }) => message)).toEqual(rules);
    }
  });

  it("reads a folded description and a metadata map in the frontmatter", () => {
    const text = SKILL_MD.replace(
      /description: .*/,
      [
        "description: >",
        "  Drive the web app end to end.",
        "  Use when verifying a change to it.",
        "metadata:",
        "  author: someone",
        "license: MIT",
      ].join("\n"),
    );
    expect(lines(withTexts({ "SKILL.md": text }))).toEqual([]);
    const listed = text.replace("  author: someone", "  - someone");
    expect(lines(withTexts({ "SKILL.md": listed }))).toEqual([]);
    const unsupported = text.replace("  author: someone", "  author: someone\n  odd line");
    expect(lines(withTexts({ "SKILL.md": unsupported }))).toEqual([
      "SKILL.md:8 unsupported frontmatter line: odd line",
    ]);
    const deeper = text.replace("  author: someone", "  author:\n    name: someone");
    expect(lines(withTexts({ "SKILL.md": deeper }))).toEqual([
      "SKILL.md:8 unsupported frontmatter line: name: someone",
    ]);
    const stray = text.replace("change to it.", "change to it.\n- stray");
    expect(lines(withTexts({ "SKILL.md": stray }))).toEqual([
      "SKILL.md:6 unsupported frontmatter line: - stray",
    ]);
    const map = MAP.replace("status: draft", "status: >\n  draft\n- junk");
    expect(lintFeatureMap(map)).toEqual([
      { line: 7, key: "frontmatter", message: "unsupported frontmatter line: - junk" },
    ]);
  });

  it("refuses missing required files, files that are folders, and a skill without maps", () => {
    const input = withEntries((entries) =>
      entries
        .filter((e) => e.path !== "features/README.md" && !e.path.startsWith("drivers/"))
        .filter((e) => e.path !== "features/login.md")
        .map((e) => (e.path === "app.mjs" ? { path: "app.mjs", kind: "dir" } : e)),
    );
    expect(lines(input)).toEqual([
      "app.mjs: must be a regular file, not a folder; put the file itself here",
      "features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs",
      'features/README.md: missing; it holds the feature-map format and "Adding a feature", no list',
    ]);
    expect(lines(withEntries((e) => e.filter((x) => x.path !== "app.mjs")))).toEqual([
      "app.mjs: missing; it exports doctor(ctx) and launch(ctx)",
    ]);
    const skillFolder = withEntries((entries) =>
      entries.map((e) => (e.path === "SKILL.md" ? { path: "SKILL.md", kind: "dir" } : e)),
    );
    const texts = Object.fromEntries(
      Object.entries(skillFolder.texts).filter(([path]) => path !== "SKILL.md"),
    );
    expect(lines({ ...skillFolder, texts })).toEqual([
      "SKILL.md: must be a regular file, not a folder; put the file itself here",
    ]);
  });

  it("refuses features and drivers that are no folders", () => {
    const input = withEntries((entries) => [
      ...entries.filter((e) => !/^(drivers|features)(\/|$)/.test(e.path)),
      ...files("drivers"),
      { path: "features", kind: "symlink", target: "../maps", outside: false },
    ]);
    const folder = "must be a folder, not a file or a symlink; replace it with a folder";
    expect(lines(input)).toEqual([
      `drivers: ${folder}`,
      `features: ${folder}`,
      "features/: no feature map; add features/<id>.md and its driver drivers/<id>.mjs",
      'features/README.md: missing; it holds the feature-map format and "Adding a feature", no list',
    ]);
  });

  it("refuses a feature id that is not kebab-case", () => {
    const input = withEntries((entries) => [
      ...entries.filter((e) => !e.path.includes("login")),
      ...files("features/Log_In.md", "drivers/Log_In.mjs"),
    ]);
    expect(lines({ ...input, texts: { ...input.texts, "features/Log_In.md": MAP } })).toEqual([
      'features/Log_In.md: feature id "Log_In" must match ^[a-z0-9]+(-[a-z0-9]+)*$; rename the map and its driver',
      "drivers/Log_In.mjs: not a driver; drivers/ holds one <id>.mjs per feature map and nothing else",
      "features/Log_In.md: no driver drivers/Log_In.mjs; add the driver or remove the map",
    ]);
  });

  it("reports an invalid map with exactly the findings of lintFeatureMap", () => {
    const map = MAP.replace("## Gotchas\n\n", "").replace("status: draft", "status: done");
    const expected = lintFeatureMap(map).map(
      (f) => `features/login.md:${String(f.line)} ${f.message}`,
    );
    expect(expected.length).toBe(2);
    expect(lines(withTexts({ "features/login.md": map }))).toEqual(expected);
  });

  it("pairs every map with a driver and every driver with a map, nothing else in drivers/", () => {
    const input = withEntries((entries) => [
      ...entries.filter((e) => e.path !== "drivers/login.mjs"),
      ...files("drivers/extra.mjs", "drivers/notes.txt", "drivers/.DS_Store"),
      { path: "drivers/linked.mjs", kind: "symlink", target: "extra.mjs", outside: false },
      ...files("features/linked.md"),
    ]);
    expect(lines(input)).toEqual([
      "drivers/extra.mjs: no feature map features/extra.md; add the map (format in features/README.md) or remove the driver",
      "drivers/linked.mjs: must be a regular file, not a symlink, which is not followed; put the file itself here",
      "drivers/notes.txt: not a driver; drivers/ holds one <id>.mjs per feature map and nothing else",
      "features/login.md: no driver drivers/login.mjs; add the driver or remove the map",
    ]);
  });

  it("refuses a README that lists the features: a table line or a line naming a map file", () => {
    const readme = `${README}\n\n| id | status |\n\nSee login.md for the login.\nlogin.mdx and relogin.md are no maps.\n`;
    expect(lines(withTexts({ "features/README.md": readme }))).toEqual([
      'features/README.md:9 lists the features; the folder is the list (keep the format and "Adding a feature")',
      'features/README.md:11 lists the features; the folder is the list (keep the format and "Adding a feature")',
    ]);
  });

  it("refuses protected names at any depth and in any case, a folder once", () => {
    const input = withEntries((entries) => [
      ...entries,
      { path: "Scripts", kind: "dir" },
      ...files("Scripts/package.json", "references/AGENTS.md", "package.json"),
      ...files("tsconfig.base.json", "references/web.md", "references/CLAUDE.md", ".npmrc"),
      ...files("CODEOWNERS"),
    ]);
    const rule =
      "not allowed in a generated skill (a protected name, so its PR would wait for a human)";
    const dependencies = "the skill runs with the repo's own dependencies";
    expect(lines(input)).toEqual([
      `.npmrc: ${rule}; ${dependencies}`,
      `CODEOWNERS: ${rule}; repo settings do not belong in a skill`,
      `Scripts/: ${rule}; helpers belong in app.mjs or a driver`,
      `package.json: ${rule}; ${dependencies}`,
      `references/AGENTS.md: ${rule}; instructions belong in SKILL.md`,
      `references/CLAUDE.md: ${rule}; instructions belong in SKILL.md`,
      `tsconfig.base.json: ${rule}; the skill is plain .mjs under the repo's own config`,
    ]);
  });

  it("refuses the build files of other ecosystems: manifests, lockfiles, lint and compiler config", () => {
    const dependencies = [
      "pom.xml",
      "references/build.gradle",
      "build.gradle.kts",
      "settings.gradle",
      "references/settings.gradle.kts",
      "gradle.properties",
      "gradle.lockfile",
      "settings-gradle.lockfile",
      "Cargo.toml",
      "references/cargo.lock",
      "rust-toolchain",
      "references/rust-toolchain.toml",
      "references/PyProject.toml",
      "setup.py",
      "setup.cfg",
      "requirements.txt",
      "references/requirements-dev.in",
      "uv.lock",
      "poetry.lock",
      "references/uv.toml",
      "Poetry.toml",
      "pdm.lock",
      "Pipfile",
      "Pipfile.lock",
      "composer.json",
      "COMPOSER.LOCK",
      "go.mod",
      "features/go.sum",
      "go.work",
      "go.work.sum",
      "package-lock.json",
      "references/npm-shrinkwrap.json",
      "yarn.lock",
      ".yarnrc.yml",
      "bun.lock",
      "references/bun.lockb",
    ];
    const config = [
      "clippy.toml",
      ".clippy.toml",
      "deny.toml",
      "references/ruff.toml",
      ".ruff.toml",
      ".flake8",
      ".pylintrc",
      "pylintrc",
      "mypy.ini",
      ".mypy.ini",
      "pyrightconfig.json",
      ".importlinter",
      "phpstan.neon.dist",
      "psalm.xml",
      ".phpcs.xml.dist",
      "deptrac.yaml",
      "references/.golangci.yml",
    ];
    const input = withEntries((entries) => [...entries, ...files(...dependencies, ...config)]);
    const rule =
      "not allowed in a generated skill (a protected name, so its PR would wait for a human)";
    const dependencyFix = "the skill runs with the repo's own dependencies";
    const configFix = "the skill is plain .mjs under the repo's own config";
    const fixOf = new Map([
      ...dependencies.map((path) => [path, dependencyFix] as const),
      ...config.map((path) => [path, configFix] as const),
    ]);
    const expected = [...fixOf.keys()]
      .sort()
      .map((path) => `${path}: ${rule}; ${String(fixOf.get(path))}`);
    expect(lines(input)).toEqual(expected);
  });

  it("refuses the toolchain version files at any depth, one finding per path, and allows .nvmrc and .node-version", () => {
    const versions = [
      ".java-version",
      "references/.sdkmanrc",
      ".tool-versions",
      "features/.Python-Version",
      ".php-version",
      "references/.go-version",
    ];
    const input = withEntries((entries) => [
      ...entries,
      ...files(...versions, ".nvmrc", "references/.node-version"),
    ]);
    const rule =
      "not allowed in a generated skill (a protected name, so its PR would wait for a human)";
    const fix = "the skill runs with the repo's own dependencies";
    expect(lines(input)).toEqual([...versions].sort().map((path) => `${path}: ${rule}; ${fix}`));
  });

  it("allows names that only resemble them, and the folders and wrappers of those builds", () => {
    const input = withEntries((entries) => [
      ...entries,
      ...files("references/pyproject-notes.md", "references/cargo.md", "references/composer.md"),
      ...files("references/gradle-setup.md", "references/go.md", "references/requirements.md"),
      ...files("references/mvnw", "references/gradlew"),
      { path: "references/gradle", kind: "dir" },
      { path: "references/.cargo", kind: "dir" },
      { path: "references/requirements", kind: "dir" },
    ]);
    expect(lines(input)).toEqual([]);
  });

  it("refuses a module outside app.mjs and drivers/, which no run record binds", () => {
    const input = withEntries((entries) => [
      ...entries,
      ...files("lib/helpers.mjs", "util.js", "features/seed.cjs", "references/types.mts"),
      ...files("drivers/.shared.mjs", "drivers/lib/x.ts", "references/web.md", "data.json"),
      { path: "drivers/lib", kind: "dir" },
      { path: "lib/linked.mjs", kind: "symlink", target: "helpers.mjs", outside: false },
      { path: "out.mjs", kind: "symlink", target: "../out.mjs", outside: true },
      { path: "lib/dir.mjs", kind: "dir" },
      { path: "scripts", kind: "dir" },
      ...files("scripts/run.mjs", "references/eslint.config.mjs"),
    ]);
    const rule =
      "a module that is neither app.mjs nor a driver: no run record binds it, so an edit would not make a recorded run stale; move it into app.mjs or a driver";
    expect(lines(input)).toEqual([
      "out.mjs: symlink to ../out.mjs points out of the skill folder and is not followed; put the file itself here",
      "drivers/lib: not a driver; drivers/ holds one <id>.mjs per feature map and nothing else",
      `drivers/.shared.mjs: ${rule}`,
      `drivers/lib/x.ts: ${rule}`,
      `features/seed.cjs: ${rule}`,
      `lib/helpers.mjs: ${rule}`,
      `lib/linked.mjs: ${rule}`,
      `references/types.mts: ${rule}`,
      `util.js: ${rule}`,
      "references/eslint.config.mjs: not allowed in a generated skill (a protected name, so its PR would wait for a human); the skill is plain .mjs under the repo's own config",
      "scripts/: not allowed in a generated skill (a protected name, so its PR would wait for a human); helpers belong in app.mjs or a driver",
    ]);
  });

  it("refuses a symlink that points out of the folder once, and reports groups in order", () => {
    const input = withEntries((entries) => [
      ...entries.filter((e) => e.path !== "app.mjs"),
      { path: "app.mjs", kind: "symlink", target: "../../app.mjs", outside: true },
      { path: "references", kind: "symlink", target: "/etc", outside: true },
      ...files("AGENTS.md"),
    ]);
    const { findings } = lintVerifySkill(
      skill({
        entries: input.entries,
        texts: { ...input.texts, "SKILL.md": `${SKILL_MD}\nTBD\n` },
      }),
    );
    expect(findings.map((f) => f.file)).toEqual(["app.mjs", "references", "SKILL.md", "AGENTS.md"]);
    expect(findings[0]?.message).toBe(
      "symlink to ../../app.mjs points out of the skill folder and is not followed; put the file itself here",
    );
  });
});
