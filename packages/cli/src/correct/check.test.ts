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
import { afterEach, describe, expect, it } from "vitest";
import { checkQueueFile } from "./check.ts";

// `aletha correct check` on every shared case of `fixtures/corrections/cases.json`, each run on a
// queue file `.aletha/corrections.jsonl`: the verdict, the keys and lines each case names, and
// Stage 0's words (`REFUSALS`), which the command kept when #593 swapped the gate row
// `corrections` to it and deleted Stage 0's check.
const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const BIN = join(REPO_ROOT, "packages/cli/src/bin.ts");
const QUEUE = ".aletha/corrections.jsonl";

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

const temps: string[] = [];
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A fresh temp dir (symlinks resolved, so git's `--show-toplevel` equals it). */
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "aletha-correct-check-")));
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

/** The command's verdict on the queue `content`, and its result line. */
function verdicts(content: string | null) {
  const dir = tempDir();
  const product = checkQueueFile(writeQueue(dir, content), QUEUE);
  const verdict: Verdict = product.ok
    ? { ok: true, lines: [] }
    : { ok: false, lines: [...product.problems] };
  return { product: verdict, line: product.ok ? product.line : null };
}

const lineText = (c: LineCase) => c.line ?? JSON.stringify(c.entry);

/** The queue lines of `content` as the command counts them. */
function queueLines(content: string): number {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.length;
}

describe("correct check: the shared cases", () => {
  it.each(cases.lines)("correct check names the keys of the line: $name", (c) => {
    const v = verdicts(`${lineText(c)}\n`);
    expect(v.product.ok).toBe(c.keys.length === 0);
    if (v.product.ok) expect(v.line).toBe("corrections ok: 1 line(s)");
    for (const line of v.product.lines) expect(line.startsWith(`${QUEUE}:1: `)).toBe(true);
    const keys = v.product.lines.map((line) => /^[^:]+:1: "([^"]+)" /.exec(line)?.[1] ?? "(line)");
    expect(keys).toEqual(c.keys);
  });

  it.each(cases.files)("correct check names the invalid lines of the file: $name", (c) => {
    const v = verdicts(c.content);
    expect(v.product.ok).toBe(c.invalidLines.length === 0);
    if (v.product.ok)
      expect(v.line).toBe(`corrections ok: ${String(queueLines(c.content))} line(s)`);
    const named = v.product.lines.map((line) => Number(/^[^:]+:(\d+): /.exec(line)?.[1]));
    expect([...new Set(named)]).toEqual(c.invalidLines);
  });

  it("correct check refuses a missing file in Stage 0's words", () => {
    expect(verdicts(null).product).toEqual({ ok: false, lines: cases.missing.output });
  });

  it("correct check accepts this repo's queue, counting every line", () => {
    const queue = readFileSync(join(REPO_ROOT, QUEUE), "utf8");
    expect(checkQueueFile(join(REPO_ROOT, QUEUE), QUEUE)).toEqual({
      ok: true,
      line: `corrections ok: ${String(queueLines(queue))} line(s)`,
    });
  });
});

/**
 * Every refusal Stage 0's check had, in its words (#397 pinned the command to them; the check is
 * gone since #593): a whole-queue one, then one per queue line.
 */
const AT_LINE = String.raw`^\.aletha/corrections\.jsonl:\d+: `;
const REFUSALS: readonly RegExp[] = [
  /^\.aletha\/corrections\.jsonl is missing; create it empty$/,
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
  it("correct check: the cases make it print each refusal, and nothing else", () => {
    const printed = [
      ...cases.lines.map((c) => verdicts(`${lineText(c)}\n`).product.lines),
      ...cases.files.map((c) => verdicts(c.content).product.lines),
      verdicts(null).product.lines,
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
    expect(existsSync(join(dir, ".aletha"))).toBe(false);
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
    expect(result.stderr).toMatch(/^correct check: cannot read \.aletha\/corrections\.jsonl: /);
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
