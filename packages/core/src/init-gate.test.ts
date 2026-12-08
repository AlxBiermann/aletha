import { describe, expect, it } from "vitest";
import {
  INITIAL_PROTECTED_PATHS,
  InitGateError,
  PACKAGE_MANAGERS,
  RATCHET_ESLINT_CONFIG_PATH,
  checkPhase,
  hasEdit,
  initialGateConfig,
  parseGateConfig,
  planCheck,
  presetsForStack,
  protectedFiles,
  ratchetCommands,
  ratchetEslintConfig,
} from "./index.ts";

const PNPM = { cli: "pnpm exec aletha", eslint: "pnpm exec eslint" };
const PLAN = { ...PNPM, typescript: false };
const REPORT = ".aletha/.cache/ratchet-eslint.json";
const LINT = `mkdir -p .aletha/.cache && rm -f ${REPORT} && { pnpm exec eslint --config eslint.config.ratchet.mjs --format json --output-file ${REPORT} . || [ "$?" -eq 1 ]; }`;
const EDIT_REPORT = `mkdir -p .aletha/.cache && r=$(mktemp .aletha/.cache/ratchet-eslint-edit.XXXXXX) && trap 'rm -f "$r"' EXIT`;
const IGNORED =
  "node_modules/*|*/node_modules/*|dist/*|*/dist/*|build/*|*/build/*|out/*|*/out/*|.next/*|*/.next/*|.angular/*|*/.angular/*|coverage/*|*/coverage/*|.aletha/*";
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
});

describe("initialGateConfig: build checks", () => {
  it("puts the build rows after the script rows in the given order, phase exec, before the ratchet", () => {
    const buildChecks = [
      { id: "maven-verify", run: " ./mvnw -B verify " },
      { id: "go-test", run: "go test ./..." },
    ];
    const planned = initialGateConfig({
      ...PLAN,
      scripts: { names: ["test", "lint"], run: "pnpm run" },
      buildChecks,
    });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.slice(0, 5).map((check) => `${check.id}:${checkPhase(check)}`)).toEqual([
      "lint:exec",
      "test:exec",
      "maven-verify:exec",
      "go-test:exec",
      "ratchet:static",
    ]);
    expect(planned.checks.slice(2, 4)).toEqual([
      { id: "maven-verify", run: "./mvnw -B verify" },
      { id: "go-test", run: "go test ./..." },
    ]);
  });
});

describe("initialGateConfig without eslint", () => {
  it("plans no ratchet row, keeps the other rows, and the parser accepts it", () => {
    const planned = initialGateConfig({
      cli: "npx aletha",
      typescript: false,
      scripts: { names: ["test"], run: "npm run" },
      buildChecks: [{ id: "cargo-test", run: "cargo test --locked" }],
    });
    const parsed = parseGateConfig(JSON.parse(JSON.stringify(planned)));
    expect(parsed.checks.map((check) => check.id)).toEqual([
      "test",
      "cargo-test",
      "skills",
      "corrections",
      "feature-map",
      "map-drift",
    ]);
  });

  it("plans no script row without scripts, as for a root without package.json", () => {
    const planned = initialGateConfig({
      cli: "npx --yes aletha@0.0.0",
      typescript: false,
      buildChecks: [{ id: "cargo-test", run: "cargo test --locked" }],
    });
    expect(planned.checks.map((check) => check.id)).toEqual([
      "cargo-test",
      "skills",
      "corrections",
      "feature-map",
      "map-drift",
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
    const guarded = protectedFiles(ADMISSION, INITIAL_PROTECTED_PATHS).map(({ file }) => file);
    expect(guarded).toEqual(ADMISSION);
    const lockfiles = Object.values(PACKAGE_MANAGERS).flatMap(({ lockfiles: names }) => names);
    expect(ADMISSION.slice(2)).toEqual(lockfiles);
  });

  it("refuses a blank or multi-line command line", () => {
    expect(issuesOf(() => ratchetCommands({ cli: "\t", eslint: "npx\reslint" }))).toEqual([
      "cli: must not be blank",
      "eslint: must be one line",
    ]);
  });
});

describe("presetsForStack", () => {
  it("maps each detected stack to the presets on top of node", () => {
    expect(presetsForStack("vite-react")).toEqual(["react"]);
    expect(presetsForStack("next")).toEqual(["react"]);
    expect(presetsForStack("electron")).toEqual(["electron"]);
    expect(presetsForStack("node")).toEqual([]);
  });

  it("has no preset for a stack it does not know, also one named like an object key", () => {
    expect(presetsForStack("vue")).toEqual([]);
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

  it("writes the plugin specifier as a string literal", () => {
    const text = ratchetEslintConfig({ presets: [], typescript: false, plugin: ' a"b\\c ' });
    expect(text).toContain('import aletha from "a\\"b\\\\c";');
  });

  it("refuses a preset the plugin does not have for a stack, naming it", () => {
    const input = { presets: ["react", "vue", "node"], typescript: false, plugin: PLUGIN };
    expect(issuesOf(() => ratchetEslintConfig(input))).toEqual([
      'presets: unknown preset "vue"; known: react, electron (node and test are always applied)',
      'presets: unknown preset "node"; known: react, electron (node and test are always applied)',
    ]);
  });

  it("refuses a blank or multi-line plugin specifier", () => {
    const blank = { presets: [], typescript: false, plugin: "" };
    expect(issuesOf(() => ratchetEslintConfig(blank))).toEqual(["plugin: must not be blank"]);
    const lines = { presets: [], typescript: false, plugin: 'x";\nimport "y' };
    expect(issuesOf(() => ratchetEslintConfig(lines))).toEqual(["plugin: must be one line"]);
  });
});
