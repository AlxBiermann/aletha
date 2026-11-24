import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { checkQueueFile } from "./check.ts";

// `trellis correct check` must give Stage 0's verdict and words on every shared case of
// `fixtures/corrections/cases.json`: the gate check `corrections` still runs Stage 0, and #397
// swaps it for this command. Both run each case on a queue file `.trellis/corrections.jsonl`.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const QUEUE = ".trellis/corrections.jsonl";
const STAGE0 = join(REPO_ROOT, "tools/gate/checks/corrections.mjs");

interface LineCase {
  name: string;
  entry?: unknown;
  line?: string;
  keys: string[];
}

interface FileCase {
  name: string;
  content: string;
  invalidLines: number[];
}

const cases = JSON.parse(
  readFileSync(join(REPO_ROOT, "fixtures/corrections/cases.json"), "utf8"),
) as { lines: LineCase[]; files: FileCase[]; missing: { name: string; output: string[] } };

// Imported by URL: tools/ is untyped Stage 0 ESM (and never imports packages/).
const stage0 = (await import(pathToFileURL(STAGE0).href)) as {
  check: (root: string) => { status: "pass" | "fail"; output: string };
};

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved, so git's `--show-toplevel` equals it). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "trellis-correct-check-")));
  temps.push(dir);
  return dir;
}

/** Writes `content` as the queue of `dir`; `null` leaves the queue missing. */
function writeQueue(dir: string, content: string | null, path = QUEUE): string {
  const file = join(dir, path);
  if (content === null) return file;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
  return file;
}

interface Verdict {
  ok: boolean;
  lines: string[];
}

/** Stage 0's and the command's verdict on the queue `content`, and the command's result line. */
function verdicts(content: string | null) {
  const dir = tempDir();
  const file = writeQueue(dir, content);
  const old = stage0.check(dir);
  const product = checkQueueFile(file, QUEUE);
  const stage0Verdict: Verdict =
    old.status === "pass" ? { ok: true, lines: [] } : { ok: false, lines: old.output.split("\n") };
  const productVerdict: Verdict = product.ok
    ? { ok: true, lines: [] }
    : { ok: false, lines: [...product.problems] };
  return { stage0: stage0Verdict, product: productVerdict, line: product.ok ? product.line : null };
}

const lineText = (c: LineCase) => c.line ?? JSON.stringify(c.entry);

/** The queue lines of `content` as both validators count them. */
function queueLines(content: string): number {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

describe("correct check: the shared cases", () => {
  it.each(cases.lines)("correct check gives Stage 0's verdict and lines: line $name", (c) => {
    const v = verdicts(`${lineText(c)}\n`);
    expect(v.product).toEqual(v.stage0);
    expect(v.product.ok).toBe(c.keys.length === 0);
    if (v.product.ok) expect(v.line).toBe("corrections ok: 1 line(s)");
    else expect(v.product.lines).toHaveLength(c.keys.length);
    for (const line of v.product.lines) expect(line.startsWith(`${QUEUE}:1: `)).toBe(true);
  });

  it.each(cases.files)("correct check gives Stage 0's verdict and lines: file $name", (c) => {
    const v = verdicts(c.content);
    expect(v.product).toEqual(v.stage0);
    expect(v.product.ok).toBe(c.invalidLines.length === 0);
    if (v.product.ok)
      expect(v.line).toBe(`corrections ok: ${String(queueLines(c.content))} line(s)`);
    const named = v.product.lines.map((line) => Number(/^[^:]+:(\d+): /.exec(line)?.[1]));
    expect([...new Set(named)]).toEqual(c.invalidLines);
  });

  it("correct check gives Stage 0's verdict and line: missing file", () => {
    const v = verdicts(null);
    expect(v.product).toEqual(v.stage0);
    expect(v.product).toEqual({ ok: false, lines: cases.missing.output });
  });

  it("correct check and Stage 0 accept this repo's queue, counting every line", () => {
    const queue = readFileSync(join(REPO_ROOT, QUEUE), "utf8");
    expect(stage0.check(REPO_ROOT).status).toBe("pass");
    expect(checkQueueFile(join(REPO_ROOT, QUEUE), QUEUE)).toEqual({
      ok: true,
      line: `corrections ok: ${String(queueLines(queue))} line(s)`,
    });
  });
});

/** Every refusal Stage 0's check has: a whole-queue one, then one per queue line. */
const AT_LINE = String.raw`^\.trellis/corrections\.jsonl:\d+: `;
const REFUSALS: readonly RegExp[] = [
  /^\.trellis\/corrections\.jsonl is missing; create it empty$/,
  ...[
    String.raw`"date" must be a YYYY-MM-DD date`,
    String.raw`"class" must be kebab-case \(a-z, 0-9, -\)`,
    String.raw`"source" must be a non-empty PR, issue, or commit URL`,
    String.raw`"note" must be a non-empty string`,
    String.raw`"rule" must be null or the enforcer \(for example "gate:lint"\)`,
    "must be a JSON object",
    String.raw`invalid JSON \(.+\)`,
    "empty line; one JSON object per line",
    String.raw`duplicate of line \d+; delete one of them`,
  ].map((rest) => new RegExp(`${AT_LINE}${rest}$`)),
];

describe("correct check: every refusal is a shared case", () => {
  it("correct check: Stage 0 has exactly these refusals", () => {
    // Stage 0 refuses a line with `errors.push(`, a whole file with a `status: "fail"` return of
    // `check` (one of which returns the line errors): a new refusal of either kind needs a case.
    const source = readFileSync(STAGE0, "utf8");
    const lineRefusals = source.match(/errors\.push\(/g)?.length ?? 0;
    const fails = source.match(/status: "fail"/g)?.length ?? 0;
    expect(lineRefusals + fails - 1).toBe(REFUSALS.length);
  });

  it("correct check: the cases make Stage 0 print each refusal, and nothing else", () => {
    const printed = [
      ...cases.lines.map((c) => verdicts(`${lineText(c)}\n`).stage0.lines),
      ...cases.files.map((c) => verdicts(c.content).stage0.lines),
      verdicts(null).stage0.lines,
    ].flat();
    for (const line of printed) {
      expect(
        REFUSALS.filter((refusal) => refusal.test(line)),
        line,
      ).toHaveLength(1);
    }
    for (const refusal of REFUSALS) {
      expect(
        printed.some((line) => refusal.test(line)),
        String(refusal),
      ).toBe(true);
    }
  });
});

/**
 * Environment for git and the CLI: no inherited `GIT_*`, no user or system git config, and no
 * repository discovery above the temp dirs.
 */
const ENV: NodeJS.ProcessEnv = {
  ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CEILING_DIRECTORIES: dirname(realpathSync(tmpdir())),
};

/** A temp git repo with the queue `content` (`null`: none). */
function repoWithQueue(content: string | null): string {
  const dir = tempDir();
  const result = spawnSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env: ENV });
  if (result.status !== 0) throw new Error(`git init: ${String(result.stderr)}`);
  writeQueue(dir, content);
  return dir;
}

function check(cwd: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [BIN, "correct", "check", ...args], {
    cwd,
    encoding: "utf8",
    env: ENV,
  });
  if (result.error) throw result.error;
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

const ENTRY = { date: "2026-11-17", class: "a", source: "x", note: "n", rule: null };
const line = (overrides: Record<string, unknown> = {}) =>
  JSON.stringify({ ...ENTRY, ...overrides });

/** The parser's own wording, so the expectation does not depend on the Node version. */
function jsonError(text: string): string {
  try {
    JSON.parse(text);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`${text} parses`);
}

describe("correct check: the command", () => {
  it("correct check is green at the repo root's queue from a subdirectory", () => {
    const dir = repoWithQueue(`${line()}\n${line({ source: "y" })}\n`);
    mkdirSync(join(dir, "src"));
    expect(check(join(dir, "src"))).toEqual({
      code: 0,
      stdout: "corrections ok: 2 line(s)\n",
      stderr: "",
    });
  });

  it("correct check is green on an empty queue", () => {
    expect(check(repoWithQueue(""))).toEqual({
      code: 0,
      stdout: "corrections ok: 0 line(s)\n",
      stderr: "",
    });
  });

  it("correct check names each problem by line and key, in file order, and writes nothing", () => {
    const content = `${line()}\n${line({ date: "2026-13-01", class: "A" })}\n{nope\n\n${line()}\n`;
    const dir = repoWithQueue(content);
    const before = statSync(join(dir, QUEUE)).mtimeMs;
    expect(check(dir)).toEqual({
      code: 1,
      stdout: "",
      stderr: [
        `${QUEUE}:2: "date" must be a YYYY-MM-DD date`,
        `${QUEUE}:2: "class" must be kebab-case (a-z, 0-9, -)`,
        `${QUEUE}:3: invalid JSON (${jsonError("{nope")})`,
        `${QUEUE}:4: empty line; one JSON object per line`,
        `${QUEUE}:5: duplicate of line 1; delete one of them`,
        "",
      ].join("\n"),
    });
    expect(readFileSync(join(dir, QUEUE), "utf8")).toBe(content);
    expect(statSync(join(dir, QUEUE)).mtimeMs).toBe(before);
  });
});

describe("correct check: which queue the command reads", () => {
  it("correct check refuses a missing queue in Stage 0's words and does not create it", () => {
    const dir = repoWithQueue(null);
    const stderr = cases.missing.output.map((output) => `${output}\n`).join("");
    expect(check(dir)).toEqual({ code: 1, stdout: "", stderr });
    expect(existsSync(join(dir, ".trellis"))).toBe(false);
  });

  it("correct check --file reads and names the queue as given, from the working directory", () => {
    const dir = tempDir();
    writeQueue(dir, `${line({ rule: 3 })}\n`, "q/queue.jsonl");
    expect(check(dir, "--file", "q/queue.jsonl")).toEqual({
      code: 1,
      stdout: "",
      stderr: `q/queue.jsonl:1: "rule" must be null or the enforcer (for example "gate:lint")\n`,
    });
  });

  it("correct check reads the working directory's queue outside a git repository", () => {
    const dir = tempDir();
    expect(check(dir)).toEqual({
      code: 1,
      stdout: "",
      stderr: `${QUEUE} is missing; create it empty\n`,
    });
    writeQueue(dir, `${line()}\n`);
    expect(check(dir)).toEqual({ code: 0, stdout: "corrections ok: 1 line(s)\n", stderr: "" });
  });

  it("correct check refuses a queue it cannot read as a file", () => {
    const dir = repoWithQueue(null);
    mkdirSync(join(dir, QUEUE), { recursive: true });
    const result = check(dir);
    expect(result.code).toBe(1);
    expect(result.stderr).toMatch(/^correct check: cannot read \.trellis\/corrections\.jsonl: /);
  });

  it("correct check refuses when git cannot run, instead of reading the working directory", () => {
    const dir = repoWithQueue(`${line()}\n`);
    const result = spawnSync(process.execPath, [BIN, "correct", "check"], {
      cwd: dir,
      encoding: "utf8",
      env: { ...ENV, PATH: dir },
    });
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/^correct: cannot run git: /);
  });
});
