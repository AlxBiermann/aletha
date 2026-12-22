import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  GATE_CONFIG_PATH,
  RATCHET_ESLINT_CONFIG_PATH,
  initialGateConfig,
  parseGateConfig,
  ratchetCommands,
} from "@aletha/core";
import type { SarifStep } from "@aletha/core";
import { afterAll, describe, expect, it } from "vitest";
import workspace from "../../../../package.json" with { type: "json" };
import packageJson from "../../package.json" with { type: "json" };
import { runGate } from "../gate/index.ts";
import { gatePlanFixture, initScratchGit } from "../testing/index.ts";
import { runInit } from "./setup/run.ts";

const { BIN, LINES, NODE, REPO_ROOT, quote, writePlan } = gatePlanFixture;

const REACT_FIXTURES = join(REPO_ROOT, "fixtures/eslint-plugin/react");
const BASELINE = ".aletha/baseline.json";

const PRETTIER = `${NODE} ${quote(join(REPO_ROOT, "node_modules/prettier/bin/prettier.cjs"))}`;
const COMMANDS = ratchetCommands(LINES);

const SCRATCH = realpathSync(mkdtempSync(join(tmpdir(), "aletha-init-gate-")));
afterAll(() => {
  rmSync(SCRATCH, { recursive: true, force: true });
});

/** The environment without inherited `GIT_*` variables or user git config, with a fixed identity. */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "probe",
  GIT_AUTHOR_EMAIL: "probe@example.invalid",
  GIT_COMMITTER_NAME: "probe",
  GIT_COMMITTER_EMAIL: "probe@example.invalid",
  NO_COLOR: "1",
  FORCE_COLOR: "0",
};

/** Every test here starts ESLint and the CLI as child processes, several times. */
const SPAWNS = { timeout: 60_000 };

/** Runs `command` under `sh` in `dir`: exit code and stdout and stderr in order. */
function sh(dir: string, command: string) {
  const result = spawnSync("/bin/sh", ["-c", `exec 2>&1; ${command}`], {
    cwd: dir,
    env: ENV,
    encoding: "utf8",
  });
  return { code: result.status, out: result.stdout };
}

function git(dir: string, ...args: string[]): void {
  const result = spawnSync("git", args, { cwd: dir, env: ENV, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
}

/** Commits everything in `dir` but the `node_modules` link on `main`, `refs/remotes/origin/main` at it. */
function commitAsMain(dir: string): void {
  initScratchGit({ cwd: dir, env: ENV, quiet: true, branch: "main" });
  git(dir, "add", "-A", "--", ".", ":!node_modules");
  git(dir, "commit", "-q", "-m", "init");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
}

/**
 * A git repository as it stands after `init` in a React app: what `writePlan` writes for
 * `sarifSteps` and two components with effects, committed.
 */
function plannedRepo(name: string, sarifSteps: readonly SarifStep[] = []): string {
  const dir = join(SCRATCH, name);
  mkdirSync(join(dir, "src"), { recursive: true });
  writePlan(dir, ["vite-react"], { sarifSteps });
  for (const file of ["effects.jsx", "effects.tsx"]) {
    cpSync(join(REACT_FIXTURES, file), join(dir, "src", file));
  }
  commitAsMain(dir);
  return dir;
}

/**
 * Directories an install, a build or a drive leaves in a reference fixture and git does not
 * track: those the root `.gitignore` names, and Next's default output directories.
 */
const UNTRACKED = ["node_modules", "dist", "coverage", ".playwright-cli", ".next", "out"];

/**
 * A copy of the reference fixture `stack` as the repository tracks it, so the planned gate sees
 * the same files in a fresh checkout and in one where the fixture is installed or built.
 */
function plannedReference(stack: string): string {
  const dir = mkdtempSync(join(SCRATCH, `reference-${stack}-`));
  cpSync(join(REPO_ROOT, "fixtures/reference", stack), dir, {
    recursive: true,
    filter: (source) => !UNTRACKED.includes(basename(source)),
  });
  const manifest = JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as {
    scripts?: Record<string, string>;
  };
  writePlan(dir, [stack], { scripts: Object.keys(manifest.scripts ?? {}) });
  commitAsMain(dir);
  return dir;
}

/** The gate at `config` in `dir` (default: the planned one), run by the product's runner with this checkout's CLI. */
function gate(dir: string, only?: readonly string[], config: string = GATE_CONFIG_PATH) {
  return runGate(config, {
    cwd: dir,
    env: ENV,
    cliEntry: BIN,
    ...(only === undefined ? {} : { only }),
  });
}

/** The `fix` the plan with `sarifSteps` gives the row `id`. */
function plannedFix(id: string, sarifSteps: readonly SarifStep[] = []): string {
  const plan = initialGateConfig({ ...LINES, typescript: true, sarifSteps });
  const row = plan.checks.find((check) => check.id === id);
  return row?.fix ?? "";
}

/** Commits everything in `dir` but the `node_modules` link. */
function commitAll(dir: string, message: string): void {
  git(dir, "add", "-A", "--", ".", ":!node_modules");
  git(dir, "commit", "-q", "-m", message);
}

const OFF_PATH = "off.mjs";
const SPREAD_OFF = "      ...off,\n";
const REACT_RULES = "      ...aletha.configs.react.rules,\n";

/**
 * A planned repository whose `main` turns `aletha/no-use-effect` off through `off.mjs`, which the
 * ratchet config spreads last over the source files' rules, so its baseline holds no count of
 * that rule; checked out on a branch. Turning the rule on there stands for a new rule.
 */
function ruleOffRepo(name: string): string {
  const dir = plannedRepo(name);
  writeFileSync(join(dir, OFF_PATH), 'export default { "aletha/no-use-effect": "off" };\n');
  const config = join(dir, RATCHET_ESLINT_CONFIG_PATH);
  const planned = readFileSync(config, "utf8").replace(REACT_RULES, `${REACT_RULES}${SPREAD_OFF}`);
  writeFileSync(config, `import off from "./${OFF_PATH}";\n${planned}`);
  expect(sh(dir, COMMANDS.init)).toMatchObject({ code: 0 });
  expect(readFileSync(join(dir, BASELINE), "utf8")).not.toContain("aletha/no-use-effect");
  commitAll(dir, "rule off");
  git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(dir, "checkout", "-q", "-b", "upgrade");
  return dir;
}

const GREEN_RATCHET = { report: "✔ ratchet\n\ngate: GREEN", green: true, red: [] };

const INLINE = "src/app.component.ts";
const EXTERNAL = "src/app.component.html";
const CLEAN = "src/clean.html";

function angularRepo(stacks = ["angular"]): string {
  const dir = mkdtempSync(join(SCRATCH, "angular-"));
  mkdirSync(join(dir, "src"));
  writePlan(dir, stacks);
  writeFileSync(
    join(dir, INLINE),
    `import { Component } from "@angular/core";
@Component({ template: "<!-- existing --><p>Hello</p>" })
export class AppComponent {}
`,
  );
  writeFileSync(join(dir, EXTERNAL), "<!-- existing --><p>Hello</p>\n");
  writeFileSync(join(dir, CLEAN), "<p>Hello</p>\n");
  commitAsMain(dir);
  const created = sh(dir, COMMANDS.init);
  expect(created.code, created.out).toBe(0);
  return dir;
}

describe("the Angular ratchet with the real ESLint", SPAWNS, () => {
  it("counts comments in Angular templates, external and inline", async () => {
    const dir = angularRepo();
    const baseline = JSON.parse(readFileSync(join(dir, BASELINE), "utf8")) as unknown;
    expect(baseline).toMatchObject({
      counts: { [INLINE]: { "aletha/no-comments": 1 }, [EXTERNAL]: { "aletha/no-comments": 1 } },
    });
    expect(JSON.stringify(baseline)).not.toContain(CLEAN);
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);
    const format = sh(dir, `${PRETTIER} --check ${RATCHET_ESLINT_CONFIG_PATH}`);
    expect(format.code, format.out).toBe(0);
  });

  it.each([
    [CLEAN, "added", "1 > 0"],
    [INLINE, "added", "2 > 1"],
    [CLEAN, "@ts-expect-error", "1 > 0"],
    [INLINE, "@ts-expect-error", "2 > 1"],
  ])(
    "turns the ratchet red on a new comment in an Angular template: %s, %s",
    async (file, comment, change) => {
      const dir = angularRepo();
      const path = join(dir, file);
      writeFileSync(path, readFileSync(path, "utf8").replace("<p>", `<!-- ${comment} --><p>`));
      appendFileSync(join(dir, EXTERNAL), "<!-- another edit -->\n");
      const finding = `${file}: aletha/no-comments ${change} allowed`;
      const full = await gate(dir, ["ratchet"]);
      expect(full.red).toEqual(["ratchet"]);
      expect(full.report).toContain(finding);
      expect(full.report).toContain(`${EXTERNAL}: aletha/no-comments 2 > 1 allowed`);
      const edit = await runGate(GATE_CONFIG_PATH, { cwd: dir, env: ENV, edited: [file] });
      expect(edit.red).toEqual(["ratchet"]);
      expect(edit.report).toContain(finding);
      expect(edit.report).not.toContain(EXTERNAL);
    },
  );

  it("judges React and Angular source alongside templates even when Next is primary", async () => {
    const dir = angularRepo(["next", "angular", "vite-react", "nuxt", "vue"]);
    writeFileSync(join(dir, "src/App.vue"), vueApp(true));
    cpSync(join(REACT_FIXTURES, "effects.jsx"), join(dir, "src/effects.jsx"));
    cpSync(join(REPO_ROOT, "fixtures/eslint-plugin/angular/derived.ts"), join(dir, "src/cart.ts"));
    appendFileSync(join(dir, CLEAN), "<!-- added -->\n");
    const full = await gate(dir, ["ratchet"]);
    expect(full.red).toEqual(["ratchet"]);
    expect(full.report).toContain("src/effects.jsx: aletha/no-use-effect 5 > 0 allowed");
    expect(full.report).toContain("src/cart.ts: aletha/no-derived-state-effect 2 > 0 allowed");
    expect(full.report).toContain("src/App.vue: aletha/no-derived-watch 1 > 0 allowed");
    expect(full.report).toContain(`${CLEAN}: aletha/no-comments 1 > 0 allowed`);
  });
});

function vueApp(typescript: boolean): string {
  return `<script setup${typescript ? ' lang="ts"' : ""}>
import { ref, watch } from "vue";
const price = ref(${typescript ? "<number>1" : "1"});
const total = ref(0);
watch(price, (value${typescript ? ": number" : ""}) => { total.value = value * 2; });
</script>
<template><p>{{ total }}</p></template>
`;
}

describe.each([true, false])("Vue with TypeScript %s", SPAWNS, (typescript) => {
  const app = "src/App.vue";
  const clean = "src/Clean.vue";
  const script = "<script>export default {};</script>\n";

  function vueRepo(): string {
    const dir = mkdtempSync(join(SCRATCH, "vue-"));
    mkdirSync(join(dir, "src"));
    writePlan(dir, ["vue"], { typescript });
    writeFileSync(join(dir, app), vueApp(typescript));
    writeFileSync(join(dir, clean), script);
    const jsx = "export default () => <div/>;";
    writeFileSync(join(dir, "src/Jsx.vue"), `<script lang="jsx">${jsx}</script>`);
    if (typescript) {
      const tsx = "export default (n: number) => <div>{n}</div>;";
      writeFileSync(join(dir, "src/Tsx.vue"), `<script lang="tsx">${tsx}</script>`);
    }
    commitAsMain(dir);
    const created = sh(dir, COMMANDS.init);
    expect(created.code, created.out).toBe(0);
    return dir;
  }

  it("counts a derived watcher in a .vue file", async () => {
    const dir = vueRepo();
    const counts = JSON.parse(readFileSync(join(dir, BASELINE), "utf8")) as unknown;
    expect(counts).toMatchObject({ counts: { [app]: { "aletha/no-derived-watch": 1 } } });
    expect(JSON.stringify(counts)).not.toContain(clean);
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);
    const format = sh(dir, `${PRETTIER} --check ${RATCHET_ESLINT_CONFIG_PATH}`);
    expect(format.code, format.out).toBe(0);
  });

  it("turns the ratchet red on a new comment in a .vue file", async () => {
    const dir = vueRepo();
    writeFileSync(join(dir, clean), script.replace("export", "// added\nexport"));
    writeFileSync(join(dir, app), vueApp(typescript).replace("import", "// another\nimport"));
    const finding = `${clean}: aletha/no-comments 1 > 0 allowed`;
    const full = await gate(dir, ["ratchet"]);
    expect(full.red).toEqual(["ratchet"]);
    expect(full.report).toContain(finding);
    expect(full.report).toContain(`${app}: aletha/no-comments 1 > 0 allowed`);
    const edit = await runGate(GATE_CONFIG_PATH, { cwd: dir, env: ENV, edited: [clean] });
    expect(edit.red).toEqual(["ratchet"]);
    expect(edit.report).toContain(finding);
    expect(edit.report).not.toContain(app);
  });
});

/**
 * A linter that writes SARIF, run with `node` in phase `exec`: one result of `probe/P1` per line
 * of `findings.txt`, each naming the file on it, into `probe.sarif` in the folder it is given. The
 * script lies in `.aletha/ratchet/`, a path the policy `init` writes protects.
 */
const PROBE_PATH = ".aletha/ratchet/probe.mjs";
const PROBE: SarifStep = {
  id: "probe",
  run: `${NODE} ${PROBE_PATH} {reports}`,
  phase: "exec",
  admission: [PROBE_PATH],
};
const PROBE_SCRIPT = `import { readFileSync, writeFileSync } from "node:fs";
const results = readFileSync("findings.txt", "utf8").split("\\n").filter(Boolean).map((uri) => ({
  ruleId: "P1",
  message: { text: "found it" },
  locations: [{ physicalLocation: { artifactLocation: { uri }, region: { startLine: 1 } } }],
}));
const log = { version: "2.1.0", runs: [{ tool: { driver: { name: "probe" } }, results }] };
writeFileSync(process.argv[2] + "probe.sarif", JSON.stringify(log));
`;
const PROBE_COMMANDS = ratchetCommands({ ...LINES, sarifSteps: [PROBE] });

/** A planned repository with the `PROBE` step, one finding, and a baseline of both tools. */
function probeRepo(name: string): string {
  const dir = plannedRepo(name, [PROBE]);
  mkdirSync(join(dir, ".aletha/ratchet"), { recursive: true });
  writeFileSync(join(dir, PROBE_PATH), PROBE_SCRIPT);
  writeFileSync(join(dir, "findings.txt"), "src/effects.jsx\n");
  expect(sh(dir, PROBE_COMMANDS.init)).toMatchObject({ code: 0 });
  return dir;
}

describe("the planned gate and ratchet config, run by the real tools", SPAWNS, () => {
  it("holds a React app's existing effects in a baseline that only shrinks", async () => {
    const dir = plannedRepo("baseline");
    const jsx = join(dir, "src/effects.jsx");
    const original = readFileSync(jsx, "utf8");

    const before = await gate(dir, ["ratchet"]);
    expect(before.green).toBe(false);
    expect(before.report).toContain(`ratchet: no baseline at ${BASELINE}`);
    expect(before.report).toContain(`fix: ${plannedFix("ratchet")}`);

    const created = sh(dir, COMMANDS.init);
    expect(created).toMatchObject({ code: 0 });
    const allowed = JSON.parse(readFileSync(join(dir, BASELINE), "utf8")) as unknown;
    expect(JSON.stringify(allowed)).toContain('"src/effects.jsx":{"aletha/no-use-effect":5}');
    expect(JSON.stringify(allowed)).toContain('"src/effects.tsx":{"aletha/no-use-effect":');
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);

    appendFileSync(
      jsx,
      "\nexport function Extra() {\n  useEffect(() => {}, []);\n  return null;\n}\n",
    );
    const grown = await gate(dir, ["ratchet"]);
    expect(grown.green).toBe(false);
    expect(grown.report).toContain("src/effects.jsx: aletha/no-use-effect 6 > 5 allowed");
    expect(grown.report).toMatch(/^ {2}src\/effects\.jsx:\d+:\d+ .*Fix: /m);

    const effect =
      '  useEffect(() => {\n    setNow(new Date().toLocaleTimeString("en", { timeZone: zone }));\n  }, [zone]);\n';
    expect(original).toContain(effect);
    writeFileSync(jsx, original.replace(effect, ""));
    const lowered = sh(dir, COMMANDS.update);
    expect(lowered.out).toContain("lowered: src/effects.jsx: aletha/no-use-effect 5 → 4");
    expect(lowered.code).toBe(0);
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);

    writeFileSync(jsx, original);
    const back = await gate(dir, ["ratchet"]);
    expect(back.report).toContain("src/effects.jsx: aletha/no-use-effect 5 > 4 allowed");
  });

  it("writes files Prettier's defaults leave as they are", () => {
    const dir = plannedRepo("format");
    const checked = sh(
      dir,
      `${PRETTIER} --check ${RATCHET_ESLINT_CONFIG_PATH} ${GATE_CONFIG_PATH}`,
    );
    expect(checked).toMatchObject({ code: 0 });
  });

  it("is red on an eslint-disable comment, a config ESLint cannot load and a missing ESLint", async () => {
    const dir = plannedRepo("refusals");
    expect(sh(dir, COMMANDS.init)).toMatchObject({ code: 0 });

    const jsx = join(dir, "src/effects.jsx");
    const original = readFileSync(jsx, "utf8");
    writeFileSync(jsx, `/* eslint-disable */\n${original}`);
    const disabled = await gate(dir, ["ratchet"]);
    expect(disabled.green).toBe(false);
    expect(disabled.report).toMatch(/^src\/effects\.jsx:1:1 no rule id: /m);
    writeFileSync(jsx, original);

    const noEslint = initialGateConfig({
      ...LINES,
      eslint: "false",
      typescript: true,
    });
    writeFileSync(join(dir, "no-eslint.json"), JSON.stringify(noEslint));
    const missing = await gate(dir, ["ratchet"], "no-eslint.json");
    expect(missing.green).toBe(false);
    expect(missing.report).toContain("eslint json invalid: .aletha/.cache/ratchet-eslint.json");
    expect(missing.report).toContain("fix: ESLint did not run or left no report: install eslint");

    writeFileSync(join(dir, RATCHET_ESLINT_CONFIG_PATH), "export default [{ rules: 1 }];\n");
    const crashed = await gate(dir, ["ratchet"]);
    expect(crashed.green).toBe(false);
    expect(crashed.report).not.toContain("ratchet ok:");
    expect(crashed.report).not.toContain("ratchet check failed");
    expect(crashed.report).not.toContain("eslint json invalid");
  });

  it("is green on an empty correction queue and red, with the planned fix, without a verify skill", async () => {
    const dir = plannedRepo("builtins");
    expect(await gate(dir, ["corrections"])).toEqual({
      report: "✔ corrections\n\ngate: GREEN",
      green: true,
      red: [],
    });
    const map = await gate(dir, ["feature-map"]);
    expect(map.green).toBe(false);
    expect(map.report).toContain(`fix: ${plannedFix("feature-map")}`);
    expect(map.report).toContain("run the `create-verification-skill` skill in your harness");
    const drift = await gate(dir, ["map-drift"]);
    expect(drift.green).toBe(false);
    expect(drift.report).toContain(`fix: ${plannedFix("map-drift")}`);
  });

  it.each(["vite-react", "next", "electron", "solid", "angular", "vue"])(
    "is accepted by the runner in a copy of the %s reference fixture, its preset loaded",
    async (stack) => {
      const dir = plannedReference(stack);

      const { report, green } = await gate(dir);
      expect(green).toBe(false);
      expect(report).toContain(`ratchet: no baseline at ${BASELINE}`);
      expect(report).toMatch(/^gate: RED \(ratchet, feature-map, map-drift\)$/m);

      expect(sh(dir, COMMANDS.init)).toMatchObject({ code: 0 });
      if (stack === "vue") {
        expect(readFileSync(join(dir, BASELINE), "utf8")).not.toContain('.vue"');
      }
      const ratchet = await gate(dir, ["ratchet"]);
      expect(ratchet.green).toBe(true);
      expect(ratchet.report).toMatch(/^✔ ratchet$/m);

      if (stack === "angular") {
        const external = "src/app/app.component.html";
        const inline = "src/app/todos.component.ts";
        appendFileSync(join(dir, external), "<!-- added -->\n");
        const path = join(dir, inline);
        const source = readFileSync(path, "utf8");
        writeFileSync(path, source.replace("<section", "<!-- added --><section"));
        const edited = await gate(dir, ["ratchet"]);
        expect(edited.red).toEqual(["ratchet"]);
        expect(edited.report).toContain(`${external}: aletha/no-comments 1 > 0 allowed`);
        expect(edited.report).toContain(`${inline}: aletha/no-comments 1 > 0 allowed`);
      }
    },
  );

  async function rejects(stack: string, file: string, rule: string, edit: (s: string) => string) {
    const dir = plannedReference(stack);
    expect(sh(dir, COMMANDS.init)).toMatchObject({ code: 0 });
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);

    const app = join(dir, file);
    writeFileSync(app, edit(readFileSync(app, "utf8")));
    const grown = await gate(dir, ["ratchet"]);
    expect(grown.green).toBe(false);
    expect(grown.red).toEqual(["ratchet"]);
    expect(grown.report).toContain(`${file}: aletha/${rule} 1 > 0 allowed`);
  }

  it("rejects a setup-time subscribe added to the Angular reference fixture", async () => {
    const file = "src/app/app.component.ts";
    await rejects("angular", file, "no-unmanaged-subscribe", (source) => {
      const setup = "constructor() {";
      expect(source).toContain(setup);
      const subscribe = "interval(1000).subscribe((n) => this.count.set(n));";
      const edited = source.replace(setup, `${setup}\n    ${subscribe}`);
      return `import { interval } from "rxjs";\n${edited}`;
    });
  });

  it("rejects a derived effect added to the Solid reference fixture after the baseline", async () => {
    await rejects("solid", "src/App.jsx", "no-derived-create-effect", (source) => {
      const root = "export function App() {";
      expect(source).toContain(root);
      const derived = `export function App(props) {
  const [, setTitle] = createSignal("");
  createEffect(() => setTitle(props.title));`;
      return source.replace(root, derived);
    });
  });

  it("rejects a derived watcher added to the Vue reference fixture after the baseline", async () => {
    await rejects("vue", "src/App.vue", "no-derived-watch", (source) => {
      expect(source).toContain("</script>");
      const derived = `const doubled = ref(0);
watch(count, (value) => { doubled.value = value * 2; });`;
      return source.replace("</script>", `${derived}\n</script>`);
    });
  });

  it("admits a new rule's existing counts in the change that edits the ratchet config", async () => {
    const dir = ruleOffRepo("admit-config");
    const config = join(dir, RATCHET_ESLINT_CONFIG_PATH);
    const text = readFileSync(config, "utf8");
    writeFileSync(
      config,
      text.replace(`import off from "./${OFF_PATH}";\n`, "").replace(SPREAD_OFF, ""),
    );
    const before = await gate(dir, ["ratchet"]);
    expect(before.green).toBe(false);
    expect(before.report).toContain("src/effects.jsx: aletha/no-use-effect 5 > 0 allowed");

    const admitted = sh(dir, COMMANDS.admit);
    expect(admitted).toMatchObject({ code: 0 });
    const allowed = JSON.stringify(JSON.parse(readFileSync(join(dir, BASELINE), "utf8")));
    expect(allowed).toContain('"src/effects.jsx":{"aletha/no-use-effect":5}');
    commitAll(dir, "turn no-use-effect on");
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);
  });

  it("is red when a branch admits a new rule without changing a listed path", async () => {
    const dir = ruleOffRepo("admit-unlisted");
    writeFileSync(join(dir, OFF_PATH), "export default {};\n");
    expect(sh(dir, COMMANDS.admit)).toMatchObject({ code: 0 });
    commitAll(dir, "turn no-use-effect on elsewhere");
    const refused = await gate(dir, ["ratchet"]);
    expect(refused.green).toBe(false);
    expect(refused.report).toContain(
      "is admitted only along with a change to one of eslint.config.ratchet.mjs, package.json, pnpm-lock.yaml",
    );

    writeFileSync(join(dir, "package.json"), '{ "private": true }\n');
    commitAll(dir, "the manifest of the upgrade");
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);
  });

  it("judges a SARIF step's log in its own row, green at the baseline and red on a new result", async () => {
    const dir = probeRepo("sarif-step");
    const allowed = JSON.stringify(JSON.parse(readFileSync(join(dir, BASELINE), "utf8")));
    expect(allowed).toContain('"probe/P1":1');
    expect(allowed).toContain('"aletha/no-use-effect":5');
    const green = { report: "✔ ratchet-exec\n\ngate: GREEN", green: true, red: [] };
    expect(await gate(dir, ["ratchet-exec"])).toEqual(green);
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);

    appendFileSync(join(dir, "findings.txt"), "src/effects.jsx\n");
    const grown = await gate(dir, ["ratchet-exec"]);
    expect(grown.green).toBe(false);
    expect(grown.report).toContain("src/effects.jsx: probe/P1 2 > 1 allowed");
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);
  });

  it("is red when a SARIF step writes no log", async () => {
    const dir = probeRepo("sarif-none");
    writeFileSync(join(dir, PROBE_PATH), "");
    const none = await gate(dir, ["ratchet-exec"]);
    expect(none.green).toBe(false);
    expect(none.report).toContain("sarif invalid: .aletha/.cache/ratchet-probe/*.sarif");
    expect(none.report).toContain(`fix: ${plannedFix("ratchet-exec", [PROBE])}`);
  });

  it("counts a Solid app's derived createEffect in the baseline and is red on a new one", async () => {
    const dir = join(SCRATCH, "solid");
    mkdirSync(join(dir, "src"), { recursive: true });
    writePlan(dir, ["solid"]);
    const app = join(dir, "src/App.jsx");
    writeFileSync(
      app,
      [
        'import { createEffect, createSignal } from "solid-js";',
        "",
        "export function App(props) {",
        '  const [label, setLabel] = createSignal("");',
        "  createEffect(() => setLabel(props.name.toUpperCase()));",
        "  return <h1>{label()}</h1>;",
        "}",
        "",
      ].join("\n"),
    );
    commitAsMain(dir);

    expect(sh(dir, COMMANDS.init)).toMatchObject({ code: 0 });
    const allowed = JSON.stringify(JSON.parse(readFileSync(join(dir, BASELINE), "utf8")));
    expect(allowed).toContain('"src/App.jsx":{"aletha/no-derived-create-effect":1}');
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);

    const text = readFileSync(app, "utf8");
    const effect = "  createEffect(() => setLabel(props.name.toUpperCase()));\n";
    const second =
      "  const [size, setSize] = createSignal(0);\n  createEffect(() => setSize(props.name.length));\n";
    writeFileSync(app, text.replace(effect, `${effect}${second}`));
    const grown = await gate(dir, ["ratchet"]);
    expect(grown.green).toBe(false);
    expect(grown.report).toContain("src/App.jsx: aletha/no-derived-create-effect 2 > 1 allowed");
  });
});

/** Maven's static row still runs Aletha's own rules, never Maven. */
const POM_XML = "<project/>\n";
const OWN_RULES = ".aletha/.cache/ratchet-aletha-rules";

/**
 * A fresh root `name` holding `files` (path to text), set up by the real `init` with the CLI line
 * `cli` (default: the line it resolves itself); its output lines.
 */
function initRoot(name: string, files: Readonly<Record<string, string>>, cli?: string) {
  const dir = join(SCRATCH, name);
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  const options = {
    root: dir,
    repo: "o/r",
    harness: "codex",
    ...(cli === undefined ? {} : { cli }),
  };
  const result = runInit(options);
  expect(result).toMatchObject({ code: 0, err: [] });
  return { dir, out: result.out };
}

/** The `run` of the `ratchet` row `init` wrote into `dir`; "" without one. */
function plannedRatchet(dir: string): string {
  const config = parseGateConfig(JSON.parse(readFileSync(join(dir, GATE_CONFIG_PATH), "utf8")));
  const row = config.checks.find((check) => check.id === "ratchet");
  return row !== undefined && "run" in row ? row.run : "";
}

/**
 * This checkout's CLI with `process.execPath` in a folder whose `npx` checks that it was asked for
 * the pinned `@ast-grep/cli` (the workspace pins the release `aletha rules` pins) and runs the
 * workspace's install of it instead of fetching it: `aletha rules` runs the `npx` next to the
 * running Node. The planned row is left as it is.
 */
function offlineCli(): string {
  const folder = join(SCRATCH, "offline-node");
  mkdirSync(folder, { recursive: true });
  const npx = join(folder, "npx");
  const astGrep = quote(join(REPO_ROOT, "node_modules/.bin/ast-grep"));
  writeFileSync(
    npx,
    `#!/bin/sh\ncase " $* " in *" --package=@ast-grep/cli@${workspace.devDependencies["@ast-grep/cli"]} "*) ;; *) echo "npx: not the pinned ast-grep: $*" >&2; exit 9 ;; esac\nwhile [ "$1" != ast-grep ]; do shift; done\nshift\nexec ${astGrep} "$@"\n`,
  );
  chmodSync(npx, 0o755);
  const preload = join(folder, "exec-path.mjs");
  writeFileSync(preload, `process.execPath = ${JSON.stringify(join(folder, "node"))};\n`);
  return `${NODE} --import ${quote(preload)} ${quote(BIN)}`;
}

describe("Aletha's own rules in the ratchet init plans", SPAWNS, () => {
  it("adds Aletha's own rules on a build-tool root", () => {
    const pinned = `npx --yes aletha@${packageJson.version}`;
    const maven = plannedRatchet(initRoot("own-maven", { "pom.xml": POM_XML }).dir);
    expect(maven).toContain(
      `rm -rf ${OWN_RULES} && mkdir -p ${OWN_RULES} && ( ${pinned} rules --out ${OWN_RULES}/aletha-rules.sarif )`,
    );
    expect(maven).toContain(`--sarif ${OWN_RULES}/*.sarif`);
    expect(maven).toContain("--admit-new-rules-if-changed .aletha/ratchet .aletha/gate.json");
    expect(maven).not.toMatch(/checkstyle|mvn|eslint/);

    const files = { "pom.xml": POM_XML, "go.mod": "module example.com/app\n" };
    const mixed = plannedRatchet(initRoot("own-mixed", files).dir);
    expect(mixed.split(" rules --out ")).toHaveLength(2);
    expect(mixed.indexOf("ratchet-golangci-lint")).toBeGreaterThan(-1);
    expect(mixed.indexOf("ratchet-golangci-lint")).toBeLessThan(mixed.indexOf(OWN_RULES));
  });

  it("adds no own-rules step on a JavaScript root", () => {
    const manifest = JSON.stringify({ name: "app", scripts: { test: "node --test" } });
    const { dir } = initRoot("own-javascript", { "package.json": manifest });
    const written = readFileSync(join(dir, GATE_CONFIG_PATH), "utf8");
    const lines = { cli: "npx aletha", eslint: "npx eslint", typescript: false };
    const before = initialGateConfig({ ...lines, scripts: { names: ["test"], run: "npm run" } });
    expect(written).toBe(`${JSON.stringify(before, null, 2)}\n`);
    expect(written).not.toContain("rules --out");
  });

  it("judges Aletha's own rules in the ratchet row, green at init's baseline and red after a time.sleep(1) is added", async () => {
    const timer = "import time\n\n\ndef wait():\n    time.sleep(1)\n";
    // A PHPMD that finds nothing: the real baseline needs no linter or network.
    const log = '{"version":"2.1.0","runs":[{"tool":{"driver":{"name":"PHPMD"}},"results":[]}]}';
    const phpmd = `#!/bin/sh\nwhile [ "$1" != --reportfile-sarif ]; do shift; done\necho '${log}' > "$2"\n`;
    const files = { "composer.json": "{}", "vendor/bin/phpmd": phpmd, "scripts/wait.py": timer };
    const { dir, out } = initRoot("own-python", files, offlineCli());
    chmodSync(join(dir, "vendor/bin/phpmd"), 0o755);
    const baseline = out[out.findIndex((line) => line.includes("create the baseline")) + 1] ?? "";
    expect(baseline).toContain(" ratchet update --init ");
    expect(sh(dir, baseline)).toMatchObject({ code: 0 });
    const allowed = JSON.stringify(JSON.parse(readFileSync(join(dir, BASELINE), "utf8")));
    expect(allowed).toContain('"scripts/wait.py":{"ast-grep/python/no-imperative-timers":1}');
    commitAsMain(dir);
    expect(await gate(dir, ["ratchet"])).toEqual(GREEN_RATCHET);

    appendFileSync(join(dir, "scripts/wait.py"), "\n\ndef again():\n    time.sleep(1)\n");
    const grown = await gate(dir, ["ratchet"]);
    expect(grown.green).toBe(false);
    expect(grown.report).toContain(
      "scripts/wait.py: ast-grep/python/no-imperative-timers 2 > 1 allowed",
    );
  });
});
