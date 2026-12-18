import { describe, expect, it } from "vitest";
import {
  INITIAL_PROTECTED_PATHS,
  InitGateError,
  PACKAGE_MANAGERS,
  RATCHET_ESLINT_CONFIG_PATH,
  checkPhase,
  detectRepo,
  hasEdit,
  initialGateConfig,
  parseGateConfig,
  planCheck,
  presetsForStack,
  presetsForStacks,
  protectedFiles,
  ratchetCommands,
  ratchetEslintConfig,
} from "./index.ts";
import type { SarifStep } from "./index.ts";

const PNPM = { cli: "pnpm exec aletha", eslint: "pnpm exec eslint" };
const PLAN = { ...PNPM, typescript: false };
const REPORT = ".aletha/.cache/ratchet-eslint.json";
const LINT = `mkdir -p .aletha/.cache && rm -f ${REPORT} && { pnpm exec eslint --config eslint.config.ratchet.mjs --format json --output-file ${REPORT} . || [ "$?" -eq 1 ]; }`;
const EDIT_REPORT = `mkdir -p .aletha/.cache && r=$(mktemp .aletha/.cache/ratchet-eslint-edit.XXXXXX) && trap 'rm -f "$r"' EXIT`;
const IGNORED =
  "node_modules/*|*/node_modules/*|dist/*|*/dist/*|build/*|*/build/*|out/*|*/out/*|.next/*|*/.next/*|.angular/*|*/.angular/*|.nuxt/*|*/.nuxt/*|.output/*|*/.output/*|.vinxi/*|*/.vinxi/*|coverage/*|*/coverage/*|.aletha/*";
/** The paths whose change admits a new rule: the ratchet config, the manifest, every lockfile. */
const ADMISSION = [
  "eslint.config.ratchet.mjs",
  "package.json",
  "pnpm-lock.yaml",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
];
const RUFF: SarifStep = {
  id: "ruff",
  run: 'uv run ruff check --output-format sarif --output-file {reports}ruff.sarif . || [ "$?" -eq 1 ]',
  phase: "static",
  admission: ["pyproject.toml", "uv.lock", ".aletha/ratchet/ruff.toml"],
};
/** clippy's JSON goes to a file first, so a failed `cargo clippy` ends the step red. */
const CLIPPY: SarifStep = {
  id: "clippy",
  run: "cargo clippy --message-format=json > {reports}clippy.json && clippy-sarif < {reports}clippy.json > {reports}clippy.sarif",
  phase: "exec",
  admission: ["Cargo.toml", "Cargo.lock", "clippy.toml"],
};
const MYPY: SarifStep = {
  id: "mypy",
  run: " mypy --output sarif > {reports}mypy.sarif ",
  phase: "static",
  admission: ["mypy.ini", "uv.lock"],
};
const NOT_BELOW =
  "is not a path below the repository root (letters, digits, . _ - + @ between slashes; no . or .. segment, no leading / or -)";

/** A step's part of a ratchet command: its folder anew, then its run in a subshell. */
function stepRun({ id, run }: SarifStep): string {
  const folder = `.aletha/.cache/ratchet-${id}`;
  return `rm -rf ${folder} && mkdir -p ${folder} && ( ${run.trim().replaceAll("{reports}", `${folder}/`)} )`;
}

/** The paths after `--admit-new-rules-if-changed` in a row's command. */
function admittedOn(command: string): readonly string[] {
  return command.split(" --admit-new-rules-if-changed ")[1]?.split(" ") ?? [];
}

function issuesOf(plan: () => unknown): readonly string[] {
  try {
    plan();
  } catch (error) {
    if (error instanceof InitGateError) return error.issues;
    throw error;
  }
  throw new Error("expected the planner to throw");
}

describe("initialGateConfig", () => {
  it("lists the repo's scripts in the gate's order, then the ratchet, then the built-ins", () => {
    const config = initialGateConfig({
      ...PLAN,
      scripts: { names: ["test", "build", "typecheck", "lint"], run: "pnpm run" },
    });
    expect(config.checks.map(({ id, run, use }) => use ?? `${id}=${run ?? ""}`)).toEqual([
      "lint=pnpm run lint",
      "typecheck=pnpm run typecheck",
      "test=pnpm run test",
      `ratchet=${ratchetCommands(PNPM).check}`,
      "aletha/skills",
      "aletha/corrections",
      "aletha/map-lint",
      "aletha/map-drift",
    ]);
    expect(Object.keys(config)).toEqual(["schema", "checks"]);
  });

  it("is a config the gate's parser accepts, as written to and read from a file", () => {
    const planned = initialGateConfig({
      ...PLAN,
      scripts: { names: ["lint", "test"], run: "pnpm run" },
    });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.map((check) => `${check.id}:${checkPhase(check)}`)).toEqual([
      "lint:exec",
      "test:exec",
      "ratchet:static",
      "skills:static",
      "corrections:static",
      "feature-map:static",
      "map-drift:static",
    ]);
    expect(parsed.budgetSeconds).toBeUndefined();
    expect(parsed.stop).toBeUndefined();
  });

  it("has only the ratchet and the built-ins for a repo without those scripts", () => {
    const config = initialGateConfig({
      ...PLAN,
      scripts: { names: ["build", "lint:fix", "pretest"], run: "pnpm run" },
    });
    expect(config.checks.map((check) => check.id)).toEqual([
      "ratchet",
      "skills",
      "corrections",
      "feature-map",
      "map-drift",
    ]);
    expect(() => parseGateConfig(config)).not.toThrow();
  });

  it("gives each row an adopter can not follow by default its own fix, naming the repo's CLI", () => {
    const fixes = new Map(initialGateConfig(PLAN).checks.map(({ id, fix }) => [id, fix]));
    const commands = ratchetCommands(PNPM);
    expect(fixes.get("skills")).toBeUndefined();
    expect(fixes.get("ratchet")).toContain(`\`${commands.init}\``);
    expect(fixes.get("ratchet")).toContain(`\`${commands.update}\``);
    expect(fixes.get("ratchet")).toContain("install eslint and every package");
    expect(fixes.get("corrections")).toContain(".aletha/corrections.jsonl is missing: create it");
    expect(fixes.get("corrections")).toContain("`pnpm exec aletha correct add --class");
    expect(fixes.get("feature-map")).toContain("`create-verification-skill` skill");
    expect(fixes.get("map-drift")).toContain("`pnpm exec aletha verify drive <feature> --record`");
    for (const fix of fixes.values()) {
      expect(fix ?? "").not.toMatch(/verify-aletha|`correct` skill|\n/);
    }
  });

  it("names the admission of a new rule in the ratchet row's fix", () => {
    const fix = initialGateConfig(PLAN).checks.find(({ id }) => id === "ratchet")?.fix ?? "";
    expect(fix).toContain(
      `after upgrading eslint-plugin-aletha or turning a rule on in eslint.config.ratchet.mjs, admit the new rule's existing violations with \`${ratchetCommands(PNPM).admit}\` and commit .aletha/baseline.json in the same change`,
    );
  });

  it("refuses blank and multi-line command lines, naming each key", () => {
    const input = {
      scripts: { names: ["lint"], run: " " },
      cli: "aletha\n--x",
      eslint: "",
      typescript: false,
    };
    expect(issuesOf(() => initialGateConfig(input))).toEqual([
      "scripts.run: must not be blank",
      "cli: must be one line",
      "eslint: must not be blank",
    ]);
  });

  it("gives the ratchet row an edit command over {files} with a report of its own per run, and the script rows none, as the parser reads it", () => {
    const planned = initialGateConfig({
      ...PLAN,
      scripts: { names: ["lint", "typecheck", "test"], run: "pnpm run" },
    });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.filter(hasEdit).map((check) => check.id)).toEqual(["ratchet"]);
    const ratchet = parsed.checks.find((check) => check.id === "ratchet");
    if (ratchet === undefined) throw new Error("expected the ratchet row");
    expect(planCheck(ratchet, { editedFiles: ["src/a.js", "-b.js"] })).toEqual({
      command: `set -- && for f in './-b.js' 'src/a.js'; do [ -f "$f" ] || continue; case "$f" in ${IGNORED}) ;; *.js|*.mjs|*.cjs|*.jsx) set -- "$@" "$f" ;; esac; done && if [ "$#" -gt 0 ]; then ${EDIT_REPORT} && { pnpm exec eslint --no-warn-ignored --config eslint.config.ratchet.mjs --format json --output-file "$r" "$@" || [ "$?" -eq 1 ]; } && pnpm exec aletha ratchet check --files "$@" --eslint-json "$r"; fi`,
    });
    for (const check of parsed.checks.filter((row) => row.id !== "ratchet")) {
      expect(planCheck(check, { editedFiles: ["src/a.js"] })).toEqual({ skip: "no edit command" });
    }
  });

  it("selects for the ratchet edit the extensions the ratchet config judges, TypeScript only with typescript", () => {
    const edit = (typescript: boolean) =>
      initialGateConfig({ ...PNPM, typescript }).checks.find((check) => check.id === "ratchet")
        ?.edit ?? "";
    expect(edit(false)).toContain(") ;; *.js|*.mjs|*.cjs|*.jsx) set --");
    expect(edit(true)).toContain(") ;; *.js|*.mjs|*.cjs|*.jsx|*.ts|*.mts|*.cts|*.tsx) set --");
    const config = ratchetEslintConfig({ presets: [], typescript: true, plugin: "p" });
    expect(config).toContain('const SOURCE_FILES = ["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"];');
    expect(config).toContain('"**/.next/**",');
  });

  it("skips Angular's cache folder .angular/ in the ratchet config and the ratchet edit filter", () => {
    const edit = initialGateConfig(PLAN).checks.find((check) => check.id === "ratchet")?.edit ?? "";
    expect(edit).toContain('case "$f" in node_modules/*|');
    expect(edit).toContain("|.angular/*|*/.angular/*|");
    const config = ratchetEslintConfig({ presets: [], typescript: false, plugin: "p" });
    expect(config).toContain('      "**/.angular/**",\n');
  });

  it("skips Nuxt's generated folders .nuxt/ and .output/ in the ratchet config and the ratchet edit filter", () => {
    const edit = initialGateConfig(PLAN).checks.find((check) => check.id === "ratchet")?.edit ?? "";
    expect(edit).toContain("|.nuxt/*|*/.nuxt/*|.output/*|*/.output/*|");
    const config = ratchetEslintConfig({ presets: [], typescript: false, plugin: "p" });
    expect(config).toContain('      "**/.nuxt/**",\n      "**/.output/**",\n');
  });

  it("skips SolidStart's generated folders .vinxi/ and .output/ in the ratchet config and the ratchet edit filter", () => {
    const edit = initialGateConfig(PLAN).checks.find((check) => check.id === "ratchet")?.edit ?? "";
    expect(edit).toContain("|.output/*|*/.output/*|.vinxi/*|*/.vinxi/*|");
    const config = ratchetEslintConfig({ presets: [], typescript: false, plugin: "p" });
    expect(config).toContain('      "**/.output/**",\n      "**/.vinxi/**",\n');
  });
});

describe("initialGateConfig: SARIF steps", () => {
  it("plans SARIF steps into the ratchet rows by phase", () => {
    const sarifSteps = [RUFF, CLIPPY, MYPY];
    const planned = initialGateConfig({ ...PLAN, sarifSteps });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.slice(0, 2).map((check) => `${check.id}:${checkPhase(check)}`)).toEqual([
      "ratchet-exec:exec",
      "ratchet:static",
    ]);
    const sarif = (...ids: string[]) =>
      `--sarif ${ids.map((id) => `.aletha/.cache/ratchet-${id}/*.sarif`).join(" ")}`;
    const paths = [".aletha/ratchet", "pyproject.toml", "uv.lock", ".aletha/ratchet/ruff.toml"];
    const admitted = [
      ...ADMISSION,
      ...paths,
      "Cargo.toml",
      "Cargo.lock",
      "clippy.toml",
      "mypy.ini",
    ];
    const admission = `--admit-new-rules-if-changed ${admitted.join(" ")}`;
    const base = "--base refs/remotes/origin/main";
    const cli = "pnpm exec aletha ratchet";
    const [exec, ratchet] = planned.checks;
    expect(exec).toEqual({
      id: "ratchet-exec",
      run: `${stepRun(CLIPPY)} && ${cli} check ${sarif("clippy")} ${base} ${admission}`,
      fix: exec?.fix,
    });
    expect(ratchet).toEqual({
      id: "ratchet",
      run: `${LINT} && ${stepRun(RUFF)} && ${stepRun(MYPY)} && ${cli} check --eslint-json ${REPORT} ${sarif("ruff", "mypy")} ${base} ${admission}`,
      edit: initialGateConfig(PLAN).checks[0]?.edit,
      phase: "static",
      fix: ratchet?.fix,
    });

    const all = `${LINT} && ${stepRun(RUFF)} && ${stepRun(CLIPPY)} && ${stepRun(MYPY)}`;
    const reports = `--eslint-json ${REPORT} ${sarif("ruff", "clippy", "mypy")}`;
    const commands = ratchetCommands({ ...PNPM, sarifSteps });
    expect(commands).toEqual({
      check: ratchet?.run,
      checkExec: exec?.run,
      init: `${all} && ${cli} update --init ${reports}`,
      update: `${all} && ${cli} update ${reports}`,
      admit: `${all} && ${cli} update ${reports} --admit-new-rules`,
    });
    for (const [row, ids] of [
      [exec, "(clippy)"],
      [ratchet, "(ruff, mypy)"],
    ] as const) {
      expect(row?.fix).toContain(`a SARIF step ${ids} failed or wrote no log`);
      expect(row?.fix).toContain(`upgrading the tool of a SARIF step ${ids} or turning a rule on`);
      for (const command of [commands.init, commands.update, commands.admit]) {
        expect(row?.fix).toContain(`\`${command}\``);
      }
    }
    expect(exec?.fix).not.toContain("ESLint");
    expect(ratchet?.fix).toContain("ESLint did not run or left no report");
  });

  it("plans only the row of the steps' phase without eslint, and no row without input", () => {
    const bare = { cli: "npx aletha", typescript: false };
    const execOnly = initialGateConfig({ ...bare, sarifSteps: [CLIPPY] });
    expect(execOnly.checks.map(({ id }) => id).slice(0, 2)).toEqual(["ratchet-exec", "skills"]);
    const [ratchet] = initialGateConfig({ ...bare, sarifSteps: [RUFF] }).checks;
    expect(ratchet).toMatchObject({ id: "ratchet", phase: "static" });
    expect(ratchet?.edit).toBeUndefined();
    expect(ratchet?.run).not.toMatch(/eslint --config|--eslint-json/);
    expect(ratchet?.fix).not.toContain("ESLint");
    expect(ratchetCommands({ cli: "npx aletha", sarifSteps: [RUFF] }).init).toBe(
      `${stepRun(RUFF)} && npx aletha ratchet update --init --sarif .aletha/.cache/ratchet-ruff/*.sarif`,
    );
    expect(issuesOf(() => ratchetCommands({ cli: "npx aletha" }))).toEqual([
      "sarifSteps: without eslint, give at least one step",
    ]);
  });

  it("refuses SARIF steps it cannot plan, naming each key", () => {
    const steps: unknown = [
      { id: "ruff", run: "ruff check --output-format sarif .", phase: "static", admission: [] },
      { id: "Ruff_2", run: " ", phase: "lint", admission: ["/etc/ruff.toml", ""] },
      { id: "ruff", run: "a > {reports}a\nb", phase: "exec", admission: ["../x", "a/./b", "-x"] },
      { id: "", run: "a > {reports}a.sarif", phase: "static", admission: ["ok/ruff.toml", "a b"] },
    ];
    const sarifSteps = steps as SarifStep[];
    const notBelow = (index: number, path: string) =>
      `sarifSteps.${String(index)}.admission: ${JSON.stringify(path)} ${NOT_BELOW}`;
    expect(issuesOf(() => initialGateConfig({ ...PLAN, sarifSteps }))).toEqual([
      "sarifSteps.0.run: must write its SARIF logs into {reports}",
      "sarifSteps.1.id: expected a kebab-case id (a-z, 0-9, -)",
      "sarifSteps.1.run: must not be blank",
      'sarifSteps.1.phase: expected static or exec, not "lint"',
      notBelow(1, "/etc/ruff.toml"),
      notBelow(1, ""),
      'sarifSteps.2.id: "ruff" repeats the id of another step',
      "sarifSteps.2.run: must be one line",
      notBelow(2, "../x"),
      notBelow(2, "a/./b"),
      notBelow(2, "-x"),
      "sarifSteps.3.id: must not be blank",
      notBelow(3, "a b"),
    ]);
  });

  it("refuses an admission path the policy init writes does not protect", () => {
    const sarifSteps = [{ ...RUFF, admission: ["ruff.toml", "src/app.py", "ruff.toml.bak"] }];
    const unprotected = (path: string) =>
      `sarifSteps.0.admission: "${path}" is not protected by the policy init writes: add a pattern for it to INITIAL_PROTECTED_PATHS`;
    expect(issuesOf(() => ratchetCommands({ ...PNPM, sarifSteps }))).toEqual([
      unprotected("src/app.py"),
      unprotected("ruff.toml.bak"),
    ]);
  });

  it("refuses a build row named like the exec ratchet row", () => {
    const buildChecks = [{ id: "ratchet-exec", run: "cargo test" }];
    const plan = () => initialGateConfig({ ...PLAN, sarifSteps: [CLIPPY], buildChecks });
    expect(issuesOf(plan)).toEqual([
      'buildChecks.0.id: "ratchet-exec" repeats the id of another row',
    ]);
  });
});

describe("initialGateConfig refuses build checks", () => {
  it("with a blank or multi-line run or id, naming each key", () => {
    const buildChecks = [
      { id: "go-test", run: " " },
      { id: "pytest", run: "uv run pytest\nrm -rf ." },
      { id: "\t", run: "cargo test" },
      { id: "phpunit\nlint", run: "vendor/bin/phpunit" },
    ];
    expect(issuesOf(() => initialGateConfig({ ...PLAN, buildChecks }))).toEqual([
      "buildChecks.0.run: must not be blank",
      "buildChecks.1.run: must be one line",
      "buildChecks.2.id: must not be blank",
      "buildChecks.3.id: must be one line",
    ]);
  });

  it("with a blank or multi-line fix, naming its key, and writes a valid fix trimmed", () => {
    const buildChecks = [
      { id: "mypy", run: "uv run --no-sync mypy --no-incremental .", fix: " " },
      { id: "go-test", run: "go test ./...", fix: "install go\nrm -rf ." },
    ];
    expect(issuesOf(() => initialGateConfig({ ...PLAN, buildChecks }))).toEqual([
      "buildChecks.0.fix: must not be blank",
      "buildChecks.1.fix: must be one line",
    ]);
    const planned = initialGateConfig({
      ...PLAN,
      buildChecks: [{ id: "mypy", run: "mypy .", fix: " install mypy " }],
    });
    expect(planned.checks.find(({ id }) => id === "mypy")).toEqual({
      id: "mypy",
      run: "mypy .",
      fix: "install mypy",
    });
  });

  it("with an id that is not kebab-case, which the gate's parser would refuse", () => {
    const buildChecks = [
      { id: "Maven_Verify", run: "mvn -B verify" },
      { id: "-go-test", run: "go test ./..." },
    ];
    expect(issuesOf(() => initialGateConfig({ ...PLAN, buildChecks }))).toEqual([
      "buildChecks.0.id: expected a kebab-case id (a-z, 0-9, -)",
      "buildChecks.1.id: expected a kebab-case id (a-z, 0-9, -)",
    ]);
  });

  it("with an id that repeats a script row's, another build row's or a built-in's", () => {
    const buildChecks = [
      { id: "test", run: "go test ./..." },
      { id: "pytest", run: "uv run pytest" },
      { id: "pytest", run: "poetry run pytest" },
      { id: "ratchet", run: "cargo test" },
      { id: "skills", run: "gradle check" },
    ];
    const plan = () =>
      initialGateConfig({ ...PLAN, scripts: { names: ["test"], run: "pnpm run" }, buildChecks });
    expect(issuesOf(plan)).toEqual([
      'buildChecks.0.id: "test" repeats the id of another row',
      'buildChecks.2.id: "pytest" repeats the id of another row',
      'buildChecks.3.id: "ratchet" repeats the id of another row',
      'buildChecks.4.id: "skills" repeats the id of another row',
    ]);
  });
});

describe("ratchetCommands", () => {
  it("lints into a fresh report, lets ESLint's exit 1 pass, then asks the ratchet", () => {
    const admission = ADMISSION.join(" ");
    expect(ratchetCommands(PNPM)).toEqual({
      check: `${LINT} && pnpm exec aletha ratchet check --eslint-json ${REPORT} --base refs/remotes/origin/main --admit-new-rules-if-changed ${admission}`,
      init: `${LINT} && pnpm exec aletha ratchet update --init --eslint-json ${REPORT}`,
      update: `${LINT} && pnpm exec aletha ratchet update --eslint-json ${REPORT}`,
      admit: `${LINT} && pnpm exec aletha ratchet update --eslint-json ${REPORT} --admit-new-rules`,
    });
    expect(RATCHET_ESLINT_CONFIG_PATH).toBe("eslint.config.ratchet.mjs");
    const lockfiles = Object.values(PACKAGE_MANAGERS).flatMap(({ lockfiles: names }) => names);
    expect(ADMISSION.slice(2)).toEqual(lockfiles);
  });

  it("protects every path the ratchet admits on, the SARIF steps' included", () => {
    const commands = ratchetCommands({ ...PNPM, sarifSteps: [RUFF, CLIPPY, MYPY] });
    const rows = [ratchetCommands(PNPM).check, commands.check, commands.checkExec ?? ""];
    const admitted = new Set(rows.flatMap(admittedOn));
    expect([...admitted]).toEqual(
      expect.arrayContaining([...ADMISSION, ".aletha/ratchet", "clippy.toml"]),
    );
    const files = [...admitted].map((path) =>
      path === ".aletha/ratchet" ? ".aletha/ratchet/ruff.toml" : path,
    );
    const guarded = protectedFiles(files, INITIAL_PROTECTED_PATHS).map(({ file }) => file);
    expect(guarded).toEqual(files);
  });

  it("refuses a blank or multi-line command line", () => {
    expect(issuesOf(() => ratchetCommands({ cli: "\t", eslint: "npx\reslint" }))).toEqual([
      "cli: must not be blank",
      "eslint: must be one line",
    ]);
  });
});

it.each([
  [{}, ["react", "solid"]],
  [{ next: "16", electron: "45" }, ["react", "electron", "solid"]],
  [{ next: "16", "@angular/core": "22" }, ["react", "solid", "angular"]],
  [{ nuxt: "4", vue: "3" }, ["react", "solid", "vue"]],
])(
  "applies the presets of every matching stack once in preset order with %j",
  (extra, expected) => {
    const dependencies = { react: "19", "react-dom": "19", vite: "8", "solid-js": "1", ...extra };
    const packageJson = { json: { dependencies } };
    const result = detectRepo({ entries: ["package.json"], workflows: [], packageJson });
    if ("problems" in result || !result.detection.packageJson)
      throw new Error("expected detection");
    const presets = presetsForStacks(result.detection.stacks.map(({ value }) => value));
    expect(presets).toEqual(expected);
  },
);

describe("presetsForStack", () => {
  it("maps each detected stack to the presets on top of node", () => {
    expect(presetsForStack("vite-react")).toEqual(["react"]);
    expect(presetsForStack("next")).toEqual(["react"]);
    expect(presetsForStack("electron")).toEqual(["electron"]);
    expect(presetsForStack("solid")).toEqual(["solid"]);
    expect(presetsForStack("angular")).toEqual(["angular"]);
    expect(presetsForStack("vue")).toEqual(["vue"]);
    expect(presetsForStack("nuxt")).toEqual(["vue"]);
    expect(presetsForStack("node")).toEqual([]);
  });

  it("has no preset for a stack it does not know, also one named like an object key", () => {
    expect(presetsForStack("unknown")).toEqual([]);
    expect(presetsForStack("constructor")).toEqual([]);
  });
});

describe("ratchetEslintConfig", () => {
  const PLUGIN = "eslint-plugin-aletha";

  it("applies node alone to JavaScript sources and test to test files", () => {
    const text = ratchetEslintConfig({ presets: [], typescript: false, plugin: PLUGIN });
    expect(text).toBe(
      [
        'import aletha from "eslint-plugin-aletha";',
        "",
        'const SOURCE_FILES = ["**/*.{js,mjs,cjs,jsx}"];',
        'const TEST_FILES = ["**/*.{test,spec}.{js,mjs,cjs,jsx}"];',
        "const LANGUAGE = {",
        "  parserOptions: { ecmaFeatures: { jsx: true } },",
        "};",
        "",
        "export default [",
        "  {",
        "    ignores: [",
        '      "**/node_modules/**",',
        '      "**/dist/**",',
        '      "**/build/**",',
        '      "**/out/**",',
        '      "**/.next/**",',
        '      "**/.angular/**",',
        '      "**/.nuxt/**",',
        '      "**/.output/**",',
        '      "**/.vinxi/**",',
        '      "**/coverage/**",',
        '      ".aletha/**",',
        "    ],",
        "  },",
        "  { linterOptions: { noInlineConfig: true } },",
        "  {",
        "    files: SOURCE_FILES,",
        "    ignores: TEST_FILES,",
        "    languageOptions: LANGUAGE,",
        "    plugins: { aletha },",
        "    rules: {",
        "      ...aletha.configs.node.rules,",
        "    },",
        "  },",
        "  {",
        "    files: TEST_FILES,",
        "    languageOptions: LANGUAGE,",
        "    plugins: { aletha },",
        "    rules: { ...aletha.configs.test.rules },",
        "  },",
        "];",
        "",
      ].join("\n"),
    );
  });

  it("adds the stack's presets once each and, with typescript, its files and parser", () => {
    const text = ratchetEslintConfig({
      presets: ["electron", "react", "react"],
      typescript: true,
      plugin: PLUGIN,
    });
    expect(text).toContain('import tseslint from "typescript-eslint";\nimport aletha from');
    expect(text).toContain('["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"]');
    expect(text).toContain('["**/*.{test,spec}.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"]');
    expect(text).toContain("const LANGUAGE = {\n  parser: tseslint.parser,\n  parserOptions:");
    expect(text).toContain(
      "    rules: {\n      ...aletha.configs.node.rules,\n      ...aletha.configs.react.rules,\n      ...aletha.configs.electron.rules,\n    },",
    );
  });

  it("holds no comment and turns no rule off: no-comments stays on with the node preset", () => {
    const text = ratchetEslintConfig({ presets: ["react"], typescript: true, plugin: PLUGIN });
    expect(text).not.toMatch(/^\s*(\/\/|\/\*)|"off"|no-comments/m);
  });

  it("spreads the solid preset a Solid repository gets on top of node", () => {
    const text = ratchetEslintConfig({
      presets: presetsForStack("solid"),
      typescript: true,
      plugin: PLUGIN,
    });
    expect(text).toContain(
      "    rules: {\n      ...aletha.configs.node.rules,\n      ...aletha.configs.solid.rules,\n    },",
    );
    expect(text).toContain('["**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}"]');
  });

  it("uses the Angular template parser and keeps stack rules on scripts", () => {
    const presets = presetsForStacks(["angular", "next", "angular"]);
    const config = ratchetEslintConfig({ presets, typescript: true, plugin: PLUGIN });
    expect(config).toContain('import templateParser from "@angular-eslint/template-parser";');
    expect(config).toContain(
      'import angularTemplate from "@angular-eslint/eslint-plugin-template";',
    );
    expect(config).toContain(
      "...aletha.configs.react.rules,\n      ...aletha.configs.angular.rules,",
    );
    expect(config).toContain(
      'files: ["**/*.ts"],\n    processor: angularTemplate.processors["extract-inline-html"],',
    );
    expect(config).toContain(
      'files: ["**/*.html"],\n    languageOptions: { parser: templateParser },\n    plugins: { aletha },\n    rules: { ...aletha.configs.node.rules },',
    );
    expect(config).not.toMatch(/^\s*(\/\/|\/\*)|"off"/m);
  });

  it("judges html in the config and edit filter only with the angular preset", () => {
    for (const stack of ["angular", "vite-react", "solid", "node"]) {
      const presets = presetsForStack(stack);
      const text = ratchetEslintConfig({ presets, typescript: false, plugin: PLUGIN });
      const edit = initialGateConfig({ ...PLAN, presets }).checks[0]?.edit ?? "";
      const angular = stack === "angular";
      expect(text.includes("**/*.html")).toBe(angular);
      expect(text.includes("@angular-eslint/")).toBe(angular);
      expect(text.includes("tseslint.parser")).toBe(angular);
      expect(edit.includes("*.html")).toBe(angular);
      expect(edit.includes("*.ts|")).toBe(angular);
    }
  });

  it.each(["vue", "nuxt"])("uses vue-eslint-parser for %s components", (stack) => {
    const presets = presetsForStack(stack);
    const config = ratchetEslintConfig({ presets, typescript: true, plugin: PLUGIN });
    expect(config).toContain('import vueParser from "vue-eslint-parser";');
    expect(config).toContain('files: ["**/*.vue"],');
    expect(config).toContain("parser: vueParser,");
    expect(config).toContain("parser: {\n          js: tseslint.parser,\n          ts: {");
    expect(config).toContain("return tseslint.parser.parseForESLint(code, ts);");
    expect(config).toContain('extraFileExtensions: [".vue"]');
    expect(config).toContain("...aletha.configs.node.rules,\n      ...aletha.configs.vue.rules,");
  });

  it("judges components in the config and edit filter only with the vue preset", () => {
    for (const stack of ["vue", "nuxt", "angular", "vite-react", "solid", "node"]) {
      const presets = presetsForStack(stack);
      const text = ratchetEslintConfig({ presets, typescript: false, plugin: PLUGIN });
      const edit = initialGateConfig({ ...PLAN, presets }).checks[0]?.edit ?? "";
      const vue = stack === "vue" || stack === "nuxt";
      expect(text.includes("**/*.vue")).toBe(vue);
      expect(text.includes("vue-eslint-parser")).toBe(vue);
      expect(text.includes("typescript-eslint")).toBe(stack === "angular");
      expect(edit.includes("*.vue")).toBe(vue);
    }
  });

  it("writes the plugin specifier as a string literal", () => {
    const text = ratchetEslintConfig({ presets: [], typescript: false, plugin: ' a"b\\c ' });
    expect(text).toContain('import aletha from "a\\"b\\\\c";');
  });

  it("refuses a preset the plugin does not have for a stack, naming it", () => {
    const input = { presets: ["react", "nuxt", "node"], typescript: false, plugin: PLUGIN };
    expect(issuesOf(() => ratchetEslintConfig(input))).toEqual([
      'presets: unknown preset "nuxt"; known: react, electron, solid, angular, vue (node and test are always applied)',
      'presets: unknown preset "node"; known: react, electron, solid, angular, vue (node and test are always applied)',
    ]);
  });

  it("refuses a blank or multi-line plugin specifier", () => {
    const blank = { presets: [], typescript: false, plugin: "" };
    expect(issuesOf(() => ratchetEslintConfig(blank))).toEqual(["plugin: must not be blank"]);
    const lines = { presets: [], typescript: false, plugin: 'x";\nimport "y' };
    expect(issuesOf(() => ratchetEslintConfig(lines))).toEqual(["plugin: must be one line"]);
  });
});
