import { describe, expect, it } from "vitest";
import {
  RATCHET_ESLINT_CONFIG_PATH,
  REPO_SIGNALS,
  SIGNAL_LIMITS,
  STOP_HOOK_HARNESSES,
  initialGateConfig,
  planStopHook,
  renderGateWorkflow,
  repoSignals,
  serializeBaseline,
  signalPaths,
  stopHookPath,
  stopHookWired,
  verifyRecordMapText,
} from "./index.ts";
import type { RepoSignal, SignalResult, StopHookHarness } from "./index.ts";

/** A stand-in for the caller's sha256: 64 hex digits that differ when the text differs. */
function hash(text: string): string {
  let sum = 7;
  for (const char of text) sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 4294967291;
  return sum.toString(16).padStart(64, "0");
}

type Texts = Record<string, string>;

/** One signal of a tree that holds the files of `texts` and the unread files `others`. */
function signal(name: RepoSignal, texts: Texts, others: readonly string[] = []): SignalResult {
  return repoSignals({ paths: [...Object.keys(texts), ...others], texts }, hash)[name];
}

/** `texts` without the file `path`. */
function without(texts: Texts, path: string): Texts {
  return Object.fromEntries(Object.entries(texts).filter(([key]) => key !== path));
}

const CLI = "npx aletha";

describe("REPO_SIGNALS", () => {
  it("names the five signals in the order of their criteria", () => {
    expect(REPO_SIGNALS).toEqual([
      "verified-features",
      "ratchet-baseline",
      "stop-hooks",
      "gate-workflows",
      "enforced-classes",
    ]);
  });

  it("has one line per signal that says what it does not show", () => {
    expect(Object.keys(SIGNAL_LIMITS)).toEqual([...REPO_SIGNALS]);
    for (const name of REPO_SIGNALS) {
      expect(SIGNAL_LIMITS[name]).toMatch(/^does not show [^\n]+$/);
    }
    expect(SIGNAL_LIMITS["gate-workflows"]).toContain("requires the check runs");
    expect(SIGNAL_LIMITS["stop-hooks"]).toContain("that anyone uses the harness");
  });

  it("an empty tree: every signal is 0 with a one-line detail, in the signals' order", () => {
    const signals = repoSignals({ paths: [], texts: {} }, hash);
    expect(Object.keys(signals)).toEqual([...REPO_SIGNALS]);
    expect(Object.values(signals).map(({ value }) => value)).toEqual([0, 0, 0, 0, 0]);
    expect(signals).toEqual({
      "verified-features": {
        value: 0,
        detail: "no feature map .agents/skills/verify-<app>/features/<id>.md",
      },
      "ratchet-baseline": { value: 0, detail: ".aletha/baseline.json: missing" },
      "stop-hooks": {
        value: 0,
        detail:
          "no hook file of a harness: .claude/settings.json, .omp/hooks/pre/aletha.ts, .cursor/hooks.json, .codex/hooks.json",
      },
      "gate-workflows": {
        value: 0,
        detail: "no workflow file .github/workflows/*.yml or *.yaml",
      },
      "enforced-classes": { value: 0, detail: ".aletha/corrections.jsonl: missing" },
    });
  });

  it("files that are not what their name says: nothing throws, every detail is one line", () => {
    const paths = [
      ".aletha/baseline.json",
      ".aletha/gate.json",
      ".aletha/corrections.jsonl",
      ...STOP_HOOK_HARNESSES.map(stopHookPath),
      ".github/workflows/ci.yml",
      ".agents/skills/verify-web/features/counter.md",
      ".agents/skills/verify-web/features/counter.run.json",
      "eslint.config.ratchet.mjs",
    ];
    for (const text of ["", "{ nope\n\n  [", "null", "[]", "\u0000\r\n---\nstatus: verified\n"]) {
      const texts = Object.fromEntries(paths.map((path) => [path, text]));
      const signals = repoSignals({ paths, texts }, hash);
      for (const name of REPO_SIGNALS) {
        expect(signals[name].value).toBe(0);
        expect(signals[name].detail).toMatch(/^[^\r\n]+$/);
      }
    }
  });
});

const SKILL = ".agents/skills/verify-web";
const APP = "export async function doctor() {}\nexport async function launch() {}\n";
const DRIVER = "export default async function drive() {}\n";
const DATE = "2026-11-20";

function mapText(status: string, date = DATE): string {
  const frontmatter = ['covers:\n  - "src/**"', `last_verified: ${date}`, `status: ${status}`];
  return ["---", ...frontmatter, "---", "", "## Sub-features", "", "- the counter", ""].join("\n");
}

/** The record `aletha verify drive <id> --record` writes for these files, with `changes` on top. */
function recordText(id: string, map: string, changes: Record<string, unknown> = {}): string {
  const files = {
    "app.mjs": hash(APP),
    [`drivers/${id}.mjs`]: hash(DRIVER),
    [`features/${id}.md`]: hash(verifyRecordMapText(map)),
  };
  const record = { schema: 1, feature: id, verdict: "ok", date: DATE, aletha: "0.1.0", files };
  return `${JSON.stringify({ ...record, ...changes }, null, 2)}\n`;
}

/** A skill folder with one feature: `app.mjs`, the driver, the map and its record. */
function skillTexts(folder: string, id: string, status = "verified"): Texts {
  const map = mapText(status);
  return {
    [`${folder}/app.mjs`]: APP,
    [`${folder}/drivers/${id}.mjs`]: DRIVER,
    [`${folder}/features/${id}.md`]: map,
    [`${folder}/features/${id}.run.json`]: recordText(id, map),
  };
}

describe("verified-features", () => {
  const MAP = `${SKILL}/features/counter.md`;
  const RECORD = `${SKILL}/features/counter.run.json`;
  const backed = skillTexts(SKILL, "counter");
  const verified = (texts: Texts, others?: readonly string[]) =>
    signal("verified-features", texts, others);

  it("counts a feature whose record backs its map", () => {
    expect(verified(backed)).toEqual({
      value: 1,
      detail:
        "1 of 1 feature map(s) under .agents/skills/verify-<app>/features/<id>.md verified by their run record",
    });
  });

  it("counts over every verify skill folder, and never the features' README", () => {
    const texts = {
      ...backed,
      ...skillTexts(SKILL, "reset"),
      ...skillTexts(".agents/skills/verify-desktop-app", "tray"),
      [`${SKILL}/features/README.md`]: mapText("verified"),
    };
    expect(verified(texts).value).toBe(3);
    expect(verified(texts).detail).toContain("3 of 3 feature map(s)");
  });

  it("the record still backs a map whose status and last_verified lines were set after it", () => {
    const map = mapText("draft", "2026-01-01");
    const texts = { ...backed, [RECORD]: recordText("counter", map) };
    expect(verified(texts).value).toBe(1);
  });

  it("rejects a verified map without a record, naming the map", () => {
    expect(verified(without(backed, RECORD))).toEqual({
      value: 0,
      detail: `${MAP}: status verified without a run record that backs it (no record features/counter.run.json); none of 1 feature map(s) is verified by a run record`,
    });
  });

  it("rejects a record whose hash of the driver differs from the file", () => {
    const texts = { ...backed, [`${SKILL}/drivers/counter.mjs`]: `${DRIVER}// edited\n` };
    const { value, detail } = verified(texts);
    expect(value).toBe(0);
    expect(detail).toContain(`${MAP}: status verified without a run record that backs it`);
    expect(detail).toContain("(changed since the recorded run: drivers/counter.mjs)");
  });

  it("rejects a record with a verdict other than ok", () => {
    const record = recordText("counter", mapText("verified"), { verdict: "failed" });
    const { value, detail } = verified({ ...backed, [RECORD]: record });
    expect(value).toBe(0);
    expect(detail).toContain(`${MAP}: status verified`);
    expect(detail).toContain("features/counter.run.json is not a valid record: verdict:");
  });

  it("rejects a record beside a draft map, naming the map and its status", () => {
    const texts = { ...backed, [MAP]: mapText("draft") };
    expect(verified(texts)).toEqual({
      value: 0,
      detail: `${MAP}: status is draft, not verified; none of 1 feature map(s) is verified by a run record`,
    });
  });

  it("rejects a skill folder whose name is not verify-…, naming the file looked for", () => {
    for (const folder of [
      ".agents/skills/check-web",
      ".agents/skills/verify",
      "skills/verify-web",
    ]) {
      expect(verified(skillTexts(folder, "counter"))).toEqual({
        value: 0,
        detail: "no feature map .agents/skills/verify-<app>/features/<id>.md",
      });
    }
  });

  it.each([
    ["another date than last_verified", { date: "2026-11-19" }, "the record's date 2026-11-19"],
    ["another feature", { feature: "reset" }, 'the record is for feature "reset"'],
    ["one file less", { files: { "app.mjs": hash(APP) } }, "the record names app.mjs, not"],
  ])("rejects a record with %s", (_name, changes, problem) => {
    const record = recordText("counter", mapText("verified"), changes);
    const { value, detail } = verified({ ...backed, [RECORD]: record });
    expect(value).toBe(0);
    expect(detail).toContain(`${MAP}: `);
    expect(detail).toContain(problem);
  });

  it("rejects a record that is no JSON, and one whose text was not read", () => {
    expect(verified({ ...backed, [RECORD]: "{ nope" }).detail).toContain(
      "(features/counter.run.json is not valid JSON)",
    );
    expect(verified(without(backed, RECORD), [RECORD]).detail).toContain(
      "(features/counter.run.json cannot be read: not read)",
    );
  });

  it("rejects a record when a file it binds is missing or was not read", () => {
    const app = `${SKILL}/app.mjs`;
    for (const result of [verified(without(backed, app)), verified(without(backed, app), [app])]) {
      expect(result.value).toBe(0);
      expect(result.detail).toContain("(missing or unreadable since the recorded run: app.mjs)");
    }
  });

  it("counts the backed features and names the first verified map that is not backed", () => {
    const texts = {
      ...backed,
      ...without(skillTexts(SKILL, "reset"), `${SKILL}/features/reset.run.json`),
      ...skillTexts(SKILL, "about", "draft"),
    };
    expect(verified(texts)).toEqual({
      value: 1,
      detail: `1 of 3 feature map(s) under .agents/skills/verify-<app>/features/<id>.md verified by their run record; the first that is not: ${SKILL}/features/reset.md: status verified without a run record that backs it (no record features/reset.run.json)`,
    });
  });

  it("gives the same result whatever the order of the paths", () => {
    const texts = {
      ...skillTexts(SKILL, "reset", "draft"),
      ...skillTexts(SKILL, "about", "stale"),
    };
    const reversed = Object.fromEntries(Object.entries(texts).reverse());
    expect(verified(reversed)).toEqual(verified(texts));
    expect(verified(texts).detail).toContain(`${SKILL}/features/about.md: status is stale`);
  });
});

const BASELINE_PATH = ".aletha/baseline.json";
const GATE_PATH = ".aletha/gate.json";
const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

describe("ratchet-baseline", () => {
  const gate = initialGateConfig({
    scripts: ["lint", "test"],
    run: "pnpm run",
    cli: "pnpm exec aletha",
    eslint: "pnpm exec eslint",
    typescript: false,
  });
  const baseline = serializeBaseline(new Map([["src/a.js", new Map([["complexity", 2]])]]));
  const ready = { [BASELINE_PATH]: baseline, [GATE_PATH]: json(gate) };
  const ratchet = (texts: Texts, others: readonly string[] = [RATCHET_ESLINT_CONFIG_PATH]) =>
    signal("ratchet-baseline", texts, others);
  /** The planned gate config with its ratchet row changed. */
  const gateWith = (changes: Record<string, unknown>): string =>
    json({
      ...gate,
      checks: gate.checks.map((check) =>
        check.id === "ratchet" ? { ...check, ...changes } : check,
      ),
    });
  /** `ready` with the ratchet row running `run`, without the ratchet ESLint config by default. */
  const row = (run: string, others: readonly string[] = []) =>
    ratchet({ ...ready, [GATE_PATH]: gateWith({ run }) }, others);
  /** `ready` with the ratchet rows `runs`, one per entry, ids `r0`, `r1`, … */
  const rows = (runs: readonly string[], others: readonly string[] = []) => {
    const planned = gate.checks.filter((check) => check.id !== "ratchet");
    const added = runs.map((run, index) => ({ id: `r${String(index)}`, run }));
    const texts = { ...ready, [GATE_PATH]: json({ ...gate, checks: [...planned, ...added] }) };
    return ratchet(texts, others);
  };
  const VALID = '.aletha/baseline.json is valid, check "ratchet" of .aletha/gate.json';
  const BLIND =
    'check "ratchet" of .aletha/gate.json runs ratchet check without --eslint-json or --sarif';
  const CONFIGS = "eslint.config.ratchet.js, eslint.config.ratchet.mjs, eslint.config.ratchet.cjs";
  const NO_CONFIG = `check "ratchet" of .aletha/gate.json runs ratchet check with --eslint-json, but there is no ${CONFIGS} in the repository root`;
  const SARIF = { value: 1, detail: `${VALID} runs ratchet check with --sarif` };

  it("ratchet-baseline is 1 for a row that reads only SARIF, without any root ESLint config", () => {
    expect(row("pnpm exec aletha ratchet check --sarif out.sarif")).toEqual(SARIF);
    expect(row("pnpm exec aletha ratchet check --sarif=out.sarif")).toEqual(SARIF);
    expect(row("aletha ratchet check --sarif a.sarif --sarif=b.sarif --base origin/main")).toEqual(
      SARIF,
    );
    expect(row("aletha ratchet check --sarif a.sarif b.sarif --base origin/main")).toEqual(SARIF);
    const produced =
      "semgrep --sarif -o out.sarif . || true; aletha ratchet check --sarif out.sarif";
    expect(row(produced)).toEqual(SARIF);
    expect(row("aletha ratchet check --sarif out.sarif", ["eslint.config.ratchet.mjs"])).toEqual(
      SARIF,
    );
    const measured = serializeBaseline(
      new Map([["src/a.py", new Map([["complexity", 1]])]]),
      new Set(),
      new Map([["src/a.py", new Map([["complexity", [12]]])]]),
    );
    const texts = {
      [BASELINE_PATH]: measured,
      [GATE_PATH]: gateWith({ run: "ratchet check --sarif r" }),
    };
    expect(ratchet(texts, [])).toEqual(SARIF);
  });

  it("ratchet-baseline is 1 for a row that reads ESLint with its config, the planned rows included", () => {
    const planned = {
      value: 1,
      detail: `${VALID} runs ratchet check with --eslint-json, eslint.config.ratchet.mjs exists`,
    };
    expect(baseline).toContain('"schema": 1');
    expect(ratchet(ready)).toEqual(planned);
    const measured = serializeBaseline(
      new Map([["src/a.js", new Map([["complexity", 2]])]]),
      new Set(),
      new Map([["src/a.js", new Map([["complexity", [13, 11]]])]]),
    );
    expect(measured).toContain('"schema": 2');
    expect(ratchet({ ...ready, [BASELINE_PATH]: measured })).toEqual(planned);
    expect(ratchet({ ...ready, [BASELINE_PATH]: serializeBaseline(new Map()) })).toEqual(planned);
    expect(row("aletha ratchet check --eslint-json=r.json", ["eslint.config.ratchet.js"])).toEqual({
      value: 1,
      detail: `${VALID} runs ratchet check with --eslint-json, eslint.config.ratchet.js exists`,
    });
    const both = row("aletha ratchet check --sarif a.sarif --eslint-json r.json", [
      "eslint.config.ratchet.cjs",
    ]);
    expect(both).toEqual({
      value: 1,
      detail: `${VALID} runs ratchet check with --eslint-json and --sarif, eslint.config.ratchet.cjs exists`,
    });
    for (const typescript of [false, true]) {
      const options = { scripts: [], run: "npm run", cli: CLI, eslint: "npx eslint", typescript };
      const texts = { ...ready, [GATE_PATH]: json(initialGateConfig(options)) };
      expect(ratchet(texts)).toEqual(planned);
    }
  });

  it("ratchet-baseline rejects a row without an input, naming the first such check", () => {
    const blind = { value: 0, detail: BLIND };
    const runs = [
      "pnpm exec aletha ratchet check",
      "pnpm exec aletha ratchet check --base origin/main",
      "aletha --sarif out.sarif ratchet check",
      "eslint --format json --output-file r.json . --eslint-json && aletha ratchet check",
      "aletha ratchet check; echo --sarif out.sarif",
      "aletha ratchet check && echo --sarif out.sarif",
      "aletha ratchet check || echo --eslint-json r.json",
      "aletha ratchet check | tee --sarif out.sarif",
      "aletha ratchet check & echo --sarif out.sarif",
      "aletha ratchet check\necho --sarif out.sarif",
      "aletha ratchet check --sarif-out out.sarif",
      "aletha ratchet check --eslint-jsonx r.json",
      "aletha ratchet check x--sarif out.sarif",
      "aletha ratchet check --sarif",
      "aletha ratchet check --sarif=",
      "aletha ratchet check --sarif; ruff check --output-format sarif .",
      "aletha ratchet check --sarif --base origin/main",
      "aletha ratchet check --eslint-json",
      "aletha ratchet check --eslint-json= --base origin/main",
    ];
    for (const run of runs) {
      expect(row(run, [RATCHET_ESLINT_CONFIG_PATH])).toEqual(blind);
    }
    const fix = "run `aletha ratchet check --sarif out.sarif` by hand";
    expect(
      ratchet({ ...ready, [GATE_PATH]: gateWith({ run: "aletha ratchet check", fix }) }),
    ).toEqual(blind);
    expect(rows(["aletha ratchet check --eslint-json r.json", "aletha ratchet check"])).toEqual({
      value: 0,
      detail: 'check "r1" of .aletha/gate.json runs ratchet check without --eslint-json or --sarif',
    });
    expect(rows(["aletha ratchet check", "aletha ratchet check --sarif out.sarif"])).toEqual({
      value: 1,
      detail:
        '.aletha/baseline.json is valid, check "r1" of .aletha/gate.json runs ratchet check with --sarif',
    });
  });

  it("ratchet-baseline rejects an ESLint input without the ratchet ESLint config in the root", () => {
    const missing = { value: 0, detail: NO_CONFIG };
    expect(ratchet(ready, [])).toEqual(missing);
    for (const others of [
      ["eslint.config.js", "packages/a/eslint.config.ratchet.mjs"],
      ["eslint.config.ratchet.ts"],
      ["eslint.config.ratchet.mjs.bak", "config/eslint.config.ratchet.cjs"],
    ]) {
      expect(ratchet(ready, others)).toEqual(missing);
    }
    expect(row("aletha ratchet check --eslint-json r.json --sarif a.sarif")).toEqual(missing);
    expect(
      rows([
        "aletha ratchet check --eslint-json r.json",
        "aletha ratchet check --eslint-json s.json",
      ]),
    ).toEqual({
      value: 0,
      detail: NO_CONFIG.replace('"ratchet"', '"r0"'),
    });
  });

  it("ratchet-baseline rejects an invalid baseline or no ratchet row, also for a --sarif row", () => {
    const sarif = { ...ready, [GATE_PATH]: gateWith({ run: "aletha ratchet check --sarif r" }) };
    for (const texts of [ready, sarif]) {
      expect(ratchet(without(texts, BASELINE_PATH))).toEqual({
        value: 0,
        detail: ".aletha/baseline.json: missing",
      });
      expect(ratchet(without(texts, BASELINE_PATH), [BASELINE_PATH])).toEqual({
        value: 0,
        detail: ".aletha/baseline.json: its text was not read",
      });
      const wrong = ratchet({ ...texts, [BASELINE_PATH]: '{"schema":3,"counts":{}}' });
      expect(wrong.value).toBe(0);
      expect(wrong.detail).toMatch(/^\.aletha\/baseline\.json: invalid: schema: /);
      const unmeasured = '{"schema":2,"counts":{"src/a.js":{"complexity":1}},"values":{}}';
      expect(ratchet({ ...texts, [BASELINE_PATH]: unmeasured })).toEqual({
        value: 0,
        detail:
          '.aletha/baseline.json: invalid: values."src/a.js".complexity: complexity has a count in this file and no measured values',
      });
      const broken = ratchet({ ...texts, [BASELINE_PATH]: '{\n  "schema": 1,\n' });
      expect(broken.detail).toMatch(/^\.aletha\/baseline\.json: not valid JSON \([^\n]+\)$/);
      expect(ratchet(without(texts, GATE_PATH)).detail).toBe(".aletha/gate.json: missing");
      expect(ratchet({ ...texts, [GATE_PATH]: '{"schema":1}' }).detail).toMatch(
        /^\.aletha\/gate\.json: invalid: checks: /,
      );
    }
    const noRow = {
      value: 0,
      detail: '.aletha/gate.json: no check whose run holds "ratchet check"',
    };
    const script =
      'node "$ALETHA_GATE_JUDGE/tools/gate/checks/ratchet.mjs" --sarif r --root "$ALETHA_GATE_ROOT"';
    for (const run of [
      script,
      "pnpm exec aletha ratchet checker --sarif r",
      "./myratchet check --sarif r",
      "ratchet  check --sarif r",
      "aletha;ratchet check --sarif r",
    ]) {
      expect(row(run, [RATCHET_ESLINT_CONFIG_PATH])).toEqual(noRow);
    }
    const fix = "run `aletha ratchet check --sarif out.sarif` by hand";
    expect(row("pnpm run lint")).toEqual(noRow);
    expect(ratchet({ ...ready, [GATE_PATH]: gateWith({ run: "pnpm run lint", fix }) }, [])).toEqual(
      noRow,
    );
  });
});

describe("stop-hooks", () => {
  const planned = (harness: StopHookHarness) => planStopHook({ harness, cli: CLI, existing: null });
  const hooks = (texts: Texts, others?: readonly string[]) => signal("stop-hooks", texts, others);
  const CLAUDE = ".claude/settings.json";
  const notWired = `${CLAUDE}: no command in its stop list that ends with " hook stop --harness claude"`;

  it("counts each harness whose hook file holds the stop command", () => {
    const texts: Texts = {};
    const counts = STOP_HOOK_HARNESSES.map((harness) => {
      const { path, content } = planned(harness);
      texts[path] = content;
      return hooks(texts).value;
    });
    expect(counts).toEqual([1, 2, 3, 4]);
    expect(hooks(texts).detail).toBe(
      "the stop command is wired for claude (.claude/settings.json), omp (.omp/hooks/pre/aletha.ts), cursor (.cursor/hooks.json), codex (.codex/hooks.json)",
    );
  });

  it("rejects a stop hook that runs another command (this repository's settings)", () => {
    const command = 'node "$CLAUDE_PROJECT_DIR/tools/hooks/stop.mjs" --harness claude';
    const settings = { hooks: { Stop: [{ hooks: [{ type: "command", command, timeout: 180 }] }] } };
    expect(hooks({ [CLAUDE]: json(settings) })).toEqual({ value: 0, detail: notWired });
  });

  it("rejects the command under PreToolUse instead of the stop list", () => {
    const command = `${CLI} hook stop --harness claude`;
    const settings = { hooks: { PreToolUse: [{ hooks: [{ type: "command", command }] }] } };
    expect(hooks({ [CLAUDE]: json(settings) })).toEqual({ value: 0, detail: notWired });
  });

  it("rejects a file that is not JSON, saying so, and one whose text was not read", () => {
    const commented = hooks({ [CLAUDE]: `// comment\n${planned("claude").content}` });
    expect(commented.value).toBe(0);
    expect(commented.detail).toMatch(/^\.claude\/settings\.json: not valid JSON \([^\n]+\)$/);
    expect(hooks({ [CLAUDE]: "[]" })).toEqual({ value: 0, detail: notWired });
    expect(hooks({}, [CLAUDE])).toEqual({ value: 0, detail: `${CLAUDE}: its text was not read` });
  });

  it("rejects the command for another harness", () => {
    const cursor = `${CLI} hook stop --harness cursor`;
    const settings = { hooks: { Stop: [{ hooks: [{ type: "command", command: cursor }] }] } };
    expect(hooks({ [CLAUDE]: json(settings) })).toEqual({ value: 0, detail: notWired });
    expect(hooks({ [CLAUDE]: planned("codex").content }).value).toBe(0);
  });

  it("rejects an omp module without the command line, naming where it was looked for", () => {
    expect(hooks({ ".omp/hooks/pre/aletha.ts": "export default function other() {}\n" })).toEqual({
      value: 0,
      detail:
        '.omp/hooks/pre/aletha.ts: no STOP_COMMAND line whose string ends with " hook stop --harness omp"',
    });
    expect(hooks({ ".omp/hooks/pre/trellis.ts": planned("omp").content }).value).toBe(0);
  });
});

describe("gate-workflows", () => {
  const FILE = ".github/workflows/aletha.yml";
  const rendered = renderGateWorkflow({ cli: CLI });
  const workflows = (texts: Texts, others?: readonly string[]) =>
    signal("gate-workflows", texts, others);
  const lacks = (parts: string, count = 1) =>
    `${FILE}: lacks ${parts} outside comment lines (the closest of ${String(count)} workflow file(s) to the workflow \`aletha gate workflow\` prints)`;
  const RUN = 'a line with "gate run" and "--results"';
  const PUBLISH = 'a line with "gate publish" and "--results"';
  /** `rendered` with every line that holds `part` rewritten. */
  const rewrite = (part: string, change: (line: string) => string): string =>
    rendered
      .split("\n")
      .map((line) => (line.includes(part) ? change(line) : line))
      .join("\n");

  it("counts the workflow `aletha gate workflow` prints, under either ending", () => {
    expect(workflows({ [FILE]: rendered })).toEqual({
      value: 1,
      detail: `a pull_request trigger, "gate run --results" and "gate publish --results" in ${FILE}`,
    });
    const install = renderGateWorkflow({
      cli: "pnpm exec aletha",
      install: "pnpm i --ignore-scripts",
    });
    const texts = {
      [FILE]: rendered.replaceAll("\n", "\r\n"),
      ".github/workflows/b.yaml": install,
    };
    expect(workflows(texts).value).toBe(2);
    expect(workflows(texts).detail).toContain(`in ${FILE}, .github/workflows/b.yaml`);
  });

  it("rejects a workflow with `gate run --results` but no `gate publish`", () => {
    const text = rewrite("gate publish", () => "        run: echo published");
    expect(workflows({ [FILE]: text })).toEqual({ value: 0, detail: lacks(PUBLISH) });
    const noResults = rewrite("gate publish", (line) => line.replace("--results", "--from"));
    expect(workflows({ [FILE]: noResults })).toEqual({ value: 0, detail: lacks(PUBLISH) });
  });

  it("rejects a workflow that triggers on pull_request_target only", () => {
    const target = rewrite("  pull_request:", () => "  pull_request_target:");
    expect(workflows({ [FILE]: target })).toEqual({
      value: 0,
      detail: lacks("a pull_request trigger"),
    });
    for (const on of [
      "on: pull_request_target",
      "on: [push, pull_request_target]",
      "on: push # pull_request",
    ]) {
      const text = rewrite("  pull_request:", () => "").replace("\non:\n", `\n${on}\n`);
      expect(workflows({ [FILE]: text }).value).toBe(0);
    }
  });

  it("counts `on:` with pull_request on the same line", () => {
    for (const on of ["on: pull_request", "on: [push, pull_request]", "on: { pull_request: {} }"]) {
      const text = rewrite("  pull_request:", () => "").replace("\non:\n", `\n${on}\n`);
      expect(workflows({ [FILE]: text }).value).toBe(1);
    }
  });

  it("rejects the two commands only in comment lines", () => {
    const commented = rewrite("--results", (line) => `        # ${line.trim()}`);
    expect(workflows({ [FILE]: commented })).toEqual({
      value: 0,
      detail: lacks(`${RUN} and ${PUBLISH}`),
    });
  });

  it("rejects a file in a subfolder or without the .yml or .yaml ending", () => {
    const texts = {
      ".github/workflows/sub/aletha.yml": rendered,
      ".github/workflows/aletha.yml.txt": rendered,
      ".github/aletha.yml": rendered,
      "workflows/aletha.yml": rendered,
    };
    expect(workflows(texts)).toEqual({
      value: 0,
      detail: "no workflow file .github/workflows/*.yml or *.yaml",
    });
  });

  it("with none, names the file that lacks the fewest parts", () => {
    const texts = {
      ".github/workflows/a-tests.yml": "on: push\njobs: {}\n",
      [FILE]: rewrite("gate publish", () => ""),
      ".github/workflows/z-target.yml": "on:\n  pull_request_target:\n",
    };
    expect(workflows(texts)).toEqual({ value: 0, detail: lacks(PUBLISH, 3) });
    expect(workflows({}, [FILE])).toEqual({ value: 0, detail: `${FILE}: its text was not read` });
  });
});

const QUEUE_PATH = ".aletha/corrections.jsonl";

function entry(name: string, rule: string | null, number = 1): string {
  const source = `https://github.com/acme/app/pull/${String(number)}`;
  return JSON.stringify({ date: DATE, class: name, source, note: "what went wrong", rule });
}

describe("enforced-classes", () => {
  const classes = (...lines: string[]) =>
    signal("enforced-classes", { [QUEUE_PATH]: lines.map((line) => `${line}\n`).join("") });

  it("counts each class once that has an entry with a gate:, ci: or hook: rule", () => {
    const result = classes(
      entry("loose-parse", "gate:lint", 1),
      entry("loose-parse", null, 2),
      entry("loose-parse", "gate:evidence", 3),
      entry("late-handler", "tools/gate/run.test.mjs ci:gate-exec", 4),
      entry("shell-guess", "hook:command-guard", 5),
      entry("no-rule-yet", null, 6),
    );
    expect(result).toEqual({
      value: 3,
      detail:
        ".aletha/corrections.jsonl: a gate:, ci: or hook: rule on late-handler, loose-parse, shell-guess",
    });
  });

  it("rejects a queue whose every rule is null", () => {
    expect(classes(entry("loose-parse", null, 1), entry("late-handler", null, 2))).toEqual({
      value: 0,
      detail:
        ".aletha/corrections.jsonl: no class with a rule word that starts with gate:, ci: or hook: (2 line(s))",
    });
  });

  it("rejects a rule that names a test file or a skill, and a prefix without a name", () => {
    const rules = [
      "tools/evidence.test.mjs",
      ".agents/skills/review-pr/SKILL.md",
      "packages/cli/src/gate/run.test.ts tools/ticket.mjs",
      "gate: lint",
      "mygate:lint",
      "Gate:lint",
      "see gate",
    ];
    const result = classes(
      ...rules.map((rule, index) => entry(`class-${String(index)}`, rule, index)),
    );
    expect(result.value).toBe(0);
    expect(result.detail).toContain("(7 line(s))");
  });

  it("rejects a gate: rule on an unclassified or dismissed entry", () => {
    const result = classes(entry("unclassified", "gate:lint", 1), entry("dismissed", "ci:gate", 2));
    expect(result.value).toBe(0);
  });

  it("rejects a queue with a line that is not valid, naming the line", () => {
    const result = classes(
      entry("loose-parse", "gate:lint", 1),
      "{ nope",
      entry("x", "ci:gate", 3),
    );
    expect(result.value).toBe(0);
    expect(result.detail).toMatch(/^\.aletha\/corrections\.jsonl: invalid: line 2: invalid JSON /);
    const noDate = JSON.stringify({
      class: "loose-parse",
      source: "s",
      note: "n",
      rule: "gate:lint",
    });
    expect(classes(noDate).detail).toMatch(
      /^\.aletha\/corrections\.jsonl: invalid: line 1: date: /,
    );
  });

  it("an empty queue is 0, and so is a tree without one", () => {
    expect(classes().detail).toContain("(0 line(s))");
    expect(signal("enforced-classes", {})).toEqual({
      value: 0,
      detail: ".aletha/corrections.jsonl: missing",
    });
  });
});

describe("signalPaths", () => {
  it("keeps the files the signals read, in the order given", () => {
    const read = [
      ".github/workflows/gate.yml",
      ".agents/skills/verify-web/features/counter.run.json",
      ".agents/skills/verify-web/features/counter.md",
      ".agents/skills/verify-web/features/README.md",
      ".agents/skills/verify-web/drivers/counter.mjs",
      ".agents/skills/verify-web/app.mjs",
      ".aletha/gate.json",
      ".aletha/corrections.jsonl",
      ".aletha/baseline.json",
      ".codex/hooks.json",
      ".cursor/hooks.json",
      ".omp/hooks/pre/aletha.ts",
      ".claude/settings.json",
      ".github/workflows/aletha.yaml",
    ];
    const notRead = [
      "eslint.config.ratchet.mjs",
      "README.md",
      "src/app.mjs",
      ".aletha/policy.json",
      ".aletha/evidence/1/evidence.json",
      ".claude/settings.local.json",
      ".omp/hooks/pre/other.ts",
      ".github/workflows/sub/gate.yml",
      ".github/workflows/notes.md",
      ".github/CODEOWNERS",
      ".agents/skills/verify-web/SKILL.md",
      ".agents/skills/verify-web/drivers/helper.js",
      ".agents/skills/verify-web/drivers/lib/counter.mjs",
      ".agents/skills/verify-web/features/sub/counter.md",
      ".agents/skills/verify-web/features/counter.json",
      ".agents/skills/work-ticket/features/counter.md",
      ".agents/skills/work-ticket/app.mjs",
      "packages/a/.aletha/baseline.json",
      "packages/a/.agents/skills/verify-web/app.mjs",
    ];
    const paths = read.flatMap((path, index) => [path, notRead[index] ?? "docs/x.md"]);
    expect(signalPaths([...paths, ...notRead])).toEqual(read);
    expect(signalPaths([])).toEqual([]);
  });

  it("names every file the signals of a complete tree read", () => {
    const texts: Texts = {
      ...skillTexts(SKILL, "counter"),
      ".github/workflows/aletha.yml": renderGateWorkflow({ cli: CLI }),
      [QUEUE_PATH]: `${entry("loose-parse", "gate:lint")}\n`,
      [BASELINE_PATH]: serializeBaseline(new Map()),
      [GATE_PATH]: json({
        schema: 1,
        checks: [{ id: "ratchet", run: `${CLI} ratchet check --sarif r.sarif` }],
      }),
    };
    for (const harness of STOP_HOOK_HARNESSES) {
      const plan = planStopHook({ harness, cli: CLI, existing: null });
      texts[plan.path] = plan.content;
    }
    const paths = [...Object.keys(texts), "eslint.config.ratchet.mjs", "src/index.js"];
    const needed = Object.fromEntries(signalPaths(paths).map((path) => [path, texts[path] ?? ""]));
    const signals = repoSignals({ paths, texts: needed }, hash);
    expect(REPO_SIGNALS.map((name) => signals[name].value)).toEqual([1, 1, 4, 1, 1]);
  });
});

describe("the planners and the signals", () => {
  it.each(STOP_HOOK_HARNESSES)("%s: what planStopHook writes is wired", (harness) => {
    const plan = planStopHook({ harness, cli: CLI, existing: null });
    expect(plan.path).toBe(stopHookPath(harness));
    expect(stopHookWired(harness, plan.content)).toBe(true);
    expect(signal("stop-hooks", { [plan.path]: plan.content }).value).toBe(1);
  });

  it("the text renderGateWorkflow returns counts as one gate workflow", () => {
    for (const install of [undefined, "npm ci --ignore-scripts"]) {
      const text = renderGateWorkflow({ cli: CLI, install });
      expect(signal("gate-workflows", { ".github/workflows/aletha.yml": text }).value).toBe(1);
    }
  });

  it("the config name initialGateConfig passes to ESLint is one the signal looks for", () => {
    const gate = initialGateConfig({
      scripts: [],
      run: "npm run",
      cli: CLI,
      eslint: "npx eslint",
      typescript: false,
    });
    const ratchet = gate.checks.find(({ id }) => id === "ratchet");
    expect(ratchet?.run).toContain(`--config ${RATCHET_ESLINT_CONFIG_PATH} `);
    const texts = { [BASELINE_PATH]: serializeBaseline(new Map()), [GATE_PATH]: json(gate) };
    expect(signal("ratchet-baseline", texts, [RATCHET_ESLINT_CONFIG_PATH]).value).toBe(1);
  });
});

describe("a detail is one line of at most 600 characters, whatever the files hold", () => {
  const MAP = `${SKILL}/features/counter.md`;

  it("a status with a line break in it", () => {
    const map = '---\nstatus: "dra\\nft"\n---\n';
    expect(signal("verified-features", { [MAP]: map })).toEqual({
      value: 0,
      detail: `${MAP}: status is dra ft, not verified; none of 1 feature map(s) is verified by a run record`,
    });
  });

  it("a path with a line break in it", () => {
    const workflow = ".github/workflows/a\nb.yml";
    expect(signalPaths([workflow])).toEqual([workflow]);
    const lacking = signal("gate-workflows", { [workflow]: "on: push\n" });
    expect(lacking.detail).toMatch(/^\.github\/workflows\/a b\.yml: lacks [^\r\n]+$/);
    const found = signal("gate-workflows", { [workflow]: renderGateWorkflow({ cli: CLI }) });
    expect(found.value).toBe(1);
    expect(found.detail).toMatch(/ in \.github\/workflows\/a b\.yml$/);
  });

  it("a record that names a feature of 40000 blanks", () => {
    const texts = skillTexts(SKILL, "counter");
    const feature = `${" ".repeat(40000)}x`;
    const record = recordText("counter", mapText("verified"), { feature });
    const { value, detail } = signal("verified-features", {
      ...texts,
      [`${SKILL}/features/counter.run.json`]: record,
    });
    expect(value).toBe(0);
    expect(detail).toHaveLength(600);
    expect(detail.startsWith(`${MAP}: status verified without a run record that backs it (`)).toBe(
      true,
    );
    expect(detail.endsWith("…")).toBe(true);
  });

  it("a queue with 40 enforced classes: the count is whole, the list is cut", () => {
    const lines = Array.from({ length: 40 }, (_unused, index) =>
      entry(`a-class-with-a-long-name-${String(index)}`, "gate:lint", index),
    );
    const result = signal("enforced-classes", { [QUEUE_PATH]: `${lines.join("\n")}\n` });
    expect(result.value).toBe(40);
    expect(result.detail).toHaveLength(600);
    expect(result.detail).toMatch(/^\.aletha\/corrections\.jsonl: a gate:, ci: or hook: rule on /);
  });

  it("a path with other control characters in it: none reaches the detail", () => {
    const workflow = ".github/workflows/a\fb\u0085c\vd\u001b[31m\te\u2028f.yml";
    const { detail } = signal("gate-workflows", { [workflow]: "on: push\n" });
    expect(detail.startsWith(".github/workflows/a b c d [31m e f.yml: lacks ")).toBe(true);
    expect(detail).toMatch(/^[^\p{Cc}\u2028\u2029]+$/u);
  });

  it("a cut inside a surrogate pair leaves no half character", () => {
    const workflow = `.github/workflows/${"a".repeat(580)}\u{1f600}.yml`;
    expect(workflow.charCodeAt(598)).toBe(0xd83d);
    const { detail } = signal("gate-workflows", { [workflow]: "on: push\n" });
    expect(detail).toBe(`.github/workflows/${"a".repeat(580)}…`);
  });
});
