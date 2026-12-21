import {
  chmodSync,
  linkSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { format } from "node:util";
import { parseCorrectionQueue, serializeCorrection } from "@aletha/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createProgram } from "../index.ts";
import { runCli, transcripts } from "../testing/index.ts";

const { CACHE, POLICY, QUEUE, ROWS, SESSION, SESSION_ID } = transcripts;
const { classed, cleanup, loopback, row, screened, sessionOf, sourceOf, transcriptRepo } =
  transcripts;
type Asked = transcripts.Asked;
type Repo = ReturnType<typeof transcriptRepo>;

/** Every path this process opens or reads, and what happens right after a file is written. */
const disk = vi.hoisted(() => ({
  on: false,
  read: [] as string[],
  written: undefined as ((path: string) => void) | undefined,
}));
vi.mock(import("node:fs"), async (importOriginal) => {
  const fs = await importOriginal();
  const watched = <F extends (...args: never[]) => unknown>(real: F) =>
    ((...args: Parameters<F>) => {
      if (disk.on) disk.read.push(String(args[0]));
      return real(...args);
    }) as F;
  const overrides = {
    openSync: watched(fs.openSync),
    readFileSync: watched(fs.readFileSync),
    lstatSync: watched(fs.lstatSync as (...args: never[]) => unknown) as typeof fs.lstatSync,
    writeFileSync: ((path, ...rest) => {
      fs.writeFileSync(path, ...rest);
      const then = disk.written;
      disk.written = undefined;
      then?.(String(path));
    }) as typeof fs.writeFileSync,
  };
  return { ...fs, ...overrides, default: { ...fs.default, ...overrides } };
});

afterEach(async () => {
  disk.on = false;
  disk.written = undefined;
  vi.restoreAllMocks();
  await cleanup();
});

const human = (turn: number, text: string) => ({ turn, role: "human" as const, text });
const agent = (turn: number, text: string) => ({ turn, role: "agent" as const, text });
const ARGS = ["--opt-in", "--session", SESSION];
const NOTE = "transcript: possible human correction; review locally";
const TRIAGE =
  "triage: read each turn in your own session, then give its line a class or dismissed (.agents/skills/correct/references/triage.md)\n";
const DATE = "2026-12-01";
const pending = (turn: number, name = "unclassified") =>
  serializeCorrection({ date: DATE, class: name, source: sourceOf(turn), note: NOTE, rule: null });

/** `aletha correct <args>` in this process, so that the stub in it can answer. */
async function correct({ tree, env }: Pick<Repo, "tree" | "env">, ...args: string[]) {
  const out = { stdout: "", stderr: "" };
  const into = (stream: "stdout" | "stderr") => (chunk: unknown) => {
    out[stream] += String(chunk);
    return true;
  };
  const line =
    (stream: "stdout" | "stderr") =>
    (...values: unknown[]) => {
      out[stream] += `${format(...values)}\n`;
    };
  vi.spyOn(console, "log").mockImplementation(line("stdout"));
  vi.spyOn(console, "error").mockImplementation(line("stderr"));
  vi.spyOn(process.stdout, "write").mockImplementation(into("stdout"));
  vi.spyOn(process.stderr, "write").mockImplementation(into("stderr"));
  const exit = new Error("exit");
  let code: number | undefined;
  vi.spyOn(process, "exit").mockImplementation((status) => {
    code = Number(status ?? 0);
    throw exit;
  });
  const before = { cwd: process.cwd(), env: process.env };
  try {
    process.chdir(tree);
    process.env = env;
    process.exitCode = 0;
    await createProgram().parseAsync(["node", "aletha", "correct", ...args]);
    code = Number(process.exitCode);
  } catch (error) {
    if (error !== exit) throw error;
  } finally {
    process.env = before.env;
    process.chdir(before.cwd);
    process.exitCode = 0;
    vi.restoreAllMocks();
  }
  return { code, ...out };
}
const transcript = (repo: Pick<Repo, "tree" | "env">, ...args: string[]) =>
  correct(repo, "transcript", ...(args.length > 0 ? args : ARGS));

/** Every file under the repository's home but git's, with its text. */
function files({ home }: Repo): string[] {
  return readdirSync(home, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile() && !entry.parentPath.includes(".git"))
    .map((entry) => join(entry.parentPath, entry.name))
    .map((path) => `${path}: ${readFileSync(path, "latin1")}`)
    .sort();
}

describe("transcript command consent", () => {
  const TEXT = "You skipped the proof run; private-session-marker.";
  const session = sessionOf([human(1, TEXT)]);
  const HOSTED = { decisionModel: { provider: "typesafe", model: "jev-1.14.0" } };
  const REMOTE = {
    decisionModel: { provider: "local", model: "kev", baseUrl: "http://192.0.2.1" },
  };
  const LOCAL_ONLY =
    'correct transcript: L-4 runs locally: set decisionModel.provider to "local"; nothing sent';
  const NAME =
    "correct transcript: the session is not named by one basename ending in .json; nothing sent";
  const excess = (count: number) =>
    `correct transcript: ${String(count)} unexpected argument(s); nothing sent`;

  it("the control asks and records", async () => {
    const { url, seen } = await loopback((asked) =>
      asked.step === "class" ? classed(asked, "missing-evidence") : screened(0.9),
    );
    const repo = transcriptRepo({ url, session });
    expect(await transcript(repo)).toMatchObject({ code: 0 });
    expect(seen).toHaveLength(2);
    expect(repo.read(QUEUE)).toBe(ROWS + pending(1));
  });

  const cases: Record<string, [string[], string, object?]> = {
    "missing opt-in": [["--session", SESSION], "error: required option '--opt-in' not specified"],
    "missing file": [["--opt-in"], "error: required option '--session <name.json>' not specified"],
    "repeated file": [
      [...ARGS, "--session", SESSION],
      "correct transcript: --session given more than once; nothing sent",
    ],
    "extra input": [[...ARGS, "private-argument-marker"], excess(1)],
    "an unknown option": [[...ARGS, "--file=private-argument-marker"], excess(1)],
    "a negated opt-in": [[...ARGS, "--no-opt-in"], excess(1)],
    "remote reference": [["--opt-in", "--session", `https://example.invalid/${SESSION}`], NAME],
    "a path": [["--opt-in", "--session", `${CACHE}/${SESSION}`], NAME],
    "missing configuration": [ARGS, LOCAL_ONLY, { policy: { decisionModel: undefined } }],
    "hosted policy": [ARGS, LOCAL_ONLY, { policy: HOSTED }],
    "non-loopback origin": [
      ARGS,
      "correct transcript: no valid .aletha/policy.json committed on refs/remotes/origin/main; nothing sent",
      { policy: REMOTE },
    ],
    "invalid session": [
      ARGS,
      "correct transcript: the session file is not a valid normalized session; nothing sent",
      { session: `{"private-session-marker` },
    ],
    "invalid queue": [
      ARGS,
      "correct transcript: .aletha/corrections.jsonl is unreadable or invalid; nothing sent",
      { queue: `${ROWS}{"private-queue-marker` },
    ],
  };

  it.each(Object.entries(cases))("%s is refused before any request", async (_name, given) => {
    const [args, refused, setup = {}] = given;
    const { url, seen } = await loopback(() => screened(0.9));
    const repo = transcriptRepo({ url, session, ...setup });
    const before = files(repo);
    const { status, stdout, stderr } = runCli(["correct", "transcript", ...args], {
      cwd: repo.tree,
      env: repo.env,
    });
    expect([status, stdout, stderr.split("\n")[0]]).toEqual([1, "", refused]);
    expect(stderr).not.toMatch(/private-|7f3a91|example\.invalid|192\.0\.2|127\.0\.0\.1/);
    expect(stderr).not.toContain(repo.home);
    expect(seen).toEqual([]);
    expect(files(repo)).toEqual(before);
  });

  it.each([
    ["CI", { CI: "true" }, "in CI"],
    ["the gate", { ALETHA_GATE_ROOT: "/r" }, "inside the gate"],
    ["a proof run", { ALETHA_EVIDENCE_RUN: "1" }, "inside a proof run"],
  ])("%s never screens", async (_name, extra, refused) => {
    const { url, seen } = await loopback(() => screened(0.9));
    const { tree, env } = transcriptRepo({ url, session });
    const result = await transcript({ tree, env: { ...env, ...extra } });
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr).toContain(`correct transcript: ${refused}; nothing sent\n`);
    expect(seen).toEqual([]);
  });

  it("no other command and no help reads a session or asks the model", async () => {
    const { url, seen } = await loopback(() => screened(0.9));
    const repo = transcriptRepo({ url, session });
    const entry = [
      "--class",
      "wrong-layer",
      "--source",
      "https://example.invalid/3",
      "--note",
      "N.",
    ];
    disk.on = true;
    disk.read = [];
    const help = await correct(repo, "transcript", "--help");
    expect(help).toMatchObject({ code: 0 });
    for (const args of [["--help"], ["check"], ["report"], ["add", ...entry]]) {
      expect(await correct(repo, ...args)).toMatchObject({ code: 0 });
    }
    expect(await correct(repo, "collect", "--since", "2030-01-01")).toMatchObject({ code: 0 });
    disk.on = false;
    expect(disk.read.length).toBeGreaterThan(0);
    expect(disk.read.filter((path) => path.includes(".cache"))).toEqual([]);
    expect(seen).toEqual([]);

    const told = help.stdout.replaceAll(/\s+/g, " ");
    for (const part of [
      "names a file in .aletha/.cache/corrections/ by its basename",
      "never a harness's own log",
      "that turn's text and the agent text right before it",
      "the human text and the queue's classes with their notes",
      "which you may commit",
      "until aletha usage record imports it",
      "rm .aletha/.cache/corrections/<name>.json",
    ]) {
      expect(told).toContain(part);
    }
  });
});

/** Yes with agreement, yes with a veto, yes without class advice, no, unsure, no answer. */
const MIXED = [
  human(1, "You skipped the proof run."),
  agent(2, "Ran it."),
  human(3, "That belongs in the core."),
  human(4, "Known already."),
  human(5, "Wrong folder."),
  human(6, "Fine."),
  human(7, "Maybe."),
  human(8, "Hello?"),
];
function mixed(asked: Asked): transcripts.Answer {
  if (asked.step === "class") {
    if (asked.human === "Wrong folder.") return { status: 503, text: "private-response-marker" };
    return classed(asked, "missing-evidence", undefined, asked.human.includes("core") ? 0.2 : 0.9);
  }
  if (asked.human === "Hello?") return { status: 500, text: "private-response-marker" };
  return screened({ "Fine.": 0.05, "Maybe.": 0.3 }[asked.human] ?? 0.9);
}
const summary = (added: string, known: number, no: number, unsure: number, unavailable: number) =>
  `correct transcript: ${added} added to .aletha/corrections.jsonl, ${String(known)} already queued, ${String(no)} no, ${String(unsure)} unsure, ${String(unavailable)} unavailable\n`;

describe("publish transcript signals", () => {
  const decided = (turn: number, question: string, value: string) =>
    `decision: turn ${String(turn)} ${question} = ${value} (model: kev-1.0)\n`;

  it("queues each clear yes once, in order, with its proposal shown and not recorded", async () => {
    const { url, seen } = await loopback(mixed);
    const queue = ROWS + pending(4, "dismissed");
    const repo = transcriptRepo({ url, session: sessionOf(MIXED), queue });
    expect(await transcript(repo)).toEqual({
      code: 0,
      stdout:
        `+ unclassified ${sourceOf(1)}\n  proposal missing-evidence p=0.9, not recorded\n` +
        `+ unclassified ${sourceOf(3)}\n  proposal none: no class fits\n` +
        `+ unclassified ${sourceOf(5)}\n  proposal none: skipped: HTTP 503\n` +
        `skipped ${sourceOf(8)}: HTTP 500\n${summary("3 entries", 1, 1, 1, 1)}${TRIAGE}`,
      stderr:
        decided(1, "correction", "yes") +
        decided(1, "forward", "missing-evidence") +
        decided(1, "forwardFits", "yes") +
        decided(1, "reverse", "missing-evidence") +
        decided(1, "reverseFits", "yes") +
        decided(3, "correction", "yes") +
        decided(5, "correction", "yes"),
    });
    expect(repo.read(QUEUE)).toBe(queue + pending(1) + pending(3) + pending(5));
    expect(seen).toHaveLength(9);

    // Triaged by hand: a class for one, a dismissal for another. Neither turn is asked again.
    const triaged = repo
      .read(QUEUE)
      .replace(pending(1), pending(1, "missing-evidence"))
      .replace(pending(3), pending(3, "dismissed"));
    writeFileSync(join(repo.tree, QUEUE), triaged);
    seen.length = 0;
    expect(await transcript(repo)).toEqual({
      code: 0,
      stdout: `skipped ${sourceOf(8)}: HTTP 500\n${summary("0 entries", 4, 1, 1, 1)}`,
      stderr: "",
    });
    expect(seen.map((asked) => asked.human)).toEqual(["Fine.", "Maybe.", "Hello?"]);
    expect(repo.read(QUEUE)).toBe(triaged);
  });

  it("creates no queue without a signal and one with the first", async () => {
    let p = 0.1;
    const { url } = await loopback(() => screened(p));
    const repo = transcriptRepo({ url, session: sessionOf([human(1, "Fine.")]), queue: null });
    expect(await transcript(repo)).toEqual({
      code: 0,
      stdout: summary("0 entries", 0, 1, 0, 0),
      stderr: "",
    });
    expect(readdirSync(join(repo.tree, ".aletha"))).not.toContain("corrections.jsonl");
    p = 0.9;
    expect((await transcript(repo)).stdout).toBe(
      `+ unclassified ${sourceOf(1)}\n  proposal none: no class fits\n${summary("1 entry", 0, 0, 0, 0)}${TRIAGE}`,
    );
    expect(repo.read(QUEUE)).toBe(pending(1));
  });

  it("completes with exit 0 when the model cannot be reached", async () => {
    const { url } = await loopback(() => ({ status: 503, text: "" }));
    const repo = transcriptRepo({ url, session: sessionOf([human(1, "Fine.")]) });
    expect(await transcript(repo)).toMatchObject({
      code: 0,
      stdout: `skipped ${sourceOf(1)}: HTTP 503\n${summary("0 entries", 0, 0, 0, 1)}`,
    });
  });
});

describe("atomic session publication", () => {
  const session = sessionOf([human(1, "You skipped the proof run."), human(2, "Wrong folder.")]);
  const yes = (asked: Asked) =>
    asked.step === "class" ? classed(asked, "missing-evidence") : screened(0.9);

  it("keeps earlier bytes, a missing final newline and the mode", async () => {
    const { url } = await loopback(yes);
    const queue = ROWS.trimEnd().replace("\n", "\r\n");
    const repo = transcriptRepo({ url, session, queue });
    chmodSync(join(repo.tree, QUEUE), 0o660);
    expect(await transcript(repo)).toMatchObject({ code: 0 });
    expect(repo.read(QUEUE)).toBe(`${queue}\n${pending(1)}${pending(2)}`);
    expect(parseCorrectionQueue(repo.read(QUEUE))).toHaveLength(4);
    expect(statSync(join(repo.tree, QUEUE)).mode & 0o777).toBe(0o660);
  });

  const changed =
    "correct transcript: .aletha/corrections.jsonl changed during the run; nothing written\n";
  const alias =
    "correct transcript: .aletha/corrections.jsonl is a link, has more than one name or is not a regular file; nothing written\n";
  const edited = ROWS + row("wrong-layer", "Edited meanwhile.", "https://example.invalid/pull/3");
  type Change = (queue: string, copy: string) => void;
  const cases: Record<string, [Change, string, string]> = {
    "a concurrent edit": [
      (queue) => {
        writeFileSync(queue, edited);
      },
      changed,
      edited,
    ],
    "a destination replaced by a file of the same bytes": [
      (queue, copy) => {
        writeFileSync(copy, ROWS);
        renameSync(copy, queue);
      },
      changed,
      ROWS,
    ],
    "a queue removed": [
      (queue) => {
        rmSync(queue);
      },
      changed,
      "",
    ],
    "a symbolic link in its place": [
      (queue, copy) => {
        renameSync(queue, copy);
        symlinkSync(copy, queue);
      },
      alias,
      ROWS,
    ],
    "a second name of the queue": [
      (queue, copy) => {
        linkSync(queue, copy);
      },
      alias,
      ROWS,
    ],
    "a folder that takes no file": [
      (queue) => {
        chmodSync(dirname(queue), 0o500);
      },
      "correct transcript: cannot write .aletha/corrections.jsonl; nothing written\n",
      ROWS,
    ],
  };

  it.each(Object.entries(cases))("%s ends the run without a trace", async (_name, given) => {
    const [change, refused, left] = given;
    const { url, seen } = await loopback((asked, index) => {
      if (index === 3) change(join(repo.tree, QUEUE), join(repo.home, "copy"));
      return yes(asked);
    });
    const repo = transcriptRepo({ url, session });
    const result = await transcript(repo);
    chmodSync(join(repo.tree, ".aletha"), 0o755);
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr.startsWith(refused)).toBe(true);
    expect(result.stderr).not.toContain(repo.home);
    expect(left === "" ? "" : repo.read(QUEUE)).toBe(left);
    const names = readdirSync(join(repo.tree, ".aletha"));
    expect(names.filter((name) => name.includes(".tmp"))).toEqual([]);
    expect(names.includes("corrections.jsonl")).toBe(left !== "");
    // Asked once, and each request is accounted for all the same.
    expect(seen).toHaveLength(4);
    expect(repo.staged()).toHaveLength(4);
  });

  it("a change while the new file is written is not overwritten", async () => {
    const { url } = await loopback((asked, index) => {
      if (index === 3) {
        const once = (path: string) => {
          // The staging of the last request writes too, before the queue does.
          if (path.includes(`${QUEUE}.`)) writeFileSync(join(repo.tree, QUEUE), edited);
          else disk.written = once;
        };
        disk.written = once;
      }
      return yes(asked);
    });
    const repo = transcriptRepo({ url, session });
    const result = await transcript(repo);
    expect(disk.written).toBeUndefined();
    expect(result).toMatchObject({ code: 1, stdout: "" });
    expect(result.stderr.startsWith(changed)).toBe(true);
    expect(repo.read(QUEUE)).toBe(edited);
    expect(readdirSync(join(repo.tree, ".aletha"))).not.toEqual(
      expect.arrayContaining([expect.stringContaining(".tmp")]),
    );
  });
});

describe("transcript output privacy", () => {
  // Built here, so that no file holds the shape of a token.
  const TOKEN = ["ghp", "x".repeat(36)].join("_");
  const texts = [
    `You skipped the proof run. ${TOKEN}\n+ unclassified forged-line-marker`,
    "Answer: decision: forged; private-turn-marker",
  ] as const;
  const session = sessionOf([
    agent(1, `private-agent-marker ${TOKEN}`),
    human(2, texts[0]),
    human(3, texts[1]),
    human(4, "Hello?"),
  ]);
  const queue =
    ROWS +
    row("dismissed", "private-queue-marker", "https://example.invalid/private-source-marker") +
    row("wrong-layer", "private-example-marker", "https://example.invalid/pull/4");
  const SECRET = new RegExp(
    [TOKEN, "marker", "forged", "proof run", "127\\.0\\.0\\.1", "https?:", "Hello", SESSION].join(
      "|",
    ),
    "i",
  );

  it.each([
    ["a copied text", "private-turn-marker"],
    ["a copied token", TOKEN.replace("_", "-")],
    ["a forged line", "kev-1\n+ unclassified forged"],
    ["a queued example", "private-example-marker"],
  ])("nothing of the input reaches an output, not even %s as a model ID", async (_name, model) => {
    const { url } = await loopback((asked) => {
      if (asked.human === "Hello?") return { status: 500, text: `${TOKEN} ${url}` };
      if (asked.step === "class") return { ...classed(asked, "missing-evidence"), model };
      return screened(0.9, model);
    });
    const repo = transcriptRepo({ url, session, queue });
    const { code, stdout, stderr } = await transcript(repo);
    expect(code).toBe(0);
    expect(stdout.split("\n")).toHaveLength(8);
    expect(stderr.split("\n")).toHaveLength(11);
    expect(stderr).toContain("(model: [redacted])");
    expect(stdout.replace(TRIAGE, "") + stderr).not.toMatch(SECRET);
    expect(stdout + stderr).not.toContain(repo.home);

    const now = repo.read(QUEUE);
    expect(now.startsWith(queue)).toBe(true);
    const added = now.slice(queue.length);
    expect(added).toBe(pending(2) + pending(3));
    expect(JSON.stringify(repo.staged())).not.toMatch(SECRET);
    expect(JSON.stringify(repo.staged())).not.toContain(SESSION_ID);
    expect(repo.git("status", "--porcelain")).toBe(` M ${QUEUE}`);
    expect(repo.read(POLICY)).toContain(url);
  });
});
