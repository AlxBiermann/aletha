// A scratch repository that opted in to local transcript screening (L-4), one synthetic session
// and a System One stub on loopback, for the tests of `correct transcript` and its operation. No
// real session, home, key or model. It imports neither `correct` nor `decide` (boundary
// `decision-isolation`): the tests call those.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { format } from "node:util";
import { initScratchGit } from "../../../../fixtures/git/scratch.ts";

export const CACHE = ".aletha/.cache/corrections";
export const QUEUE = ".aletha/corrections.jsonl";
export const POLICY = ".aletha/policy.json";
export const SESSION = "session-7f3a91.json";
export const SESSION_ID = "0f8e2c4a-7b1d-4e3f-9a2b-5c6d7e8f9a0b";
/** Names the requested model; the stub answers as `ANSWERING`. */
export const ALIAS = "kev-latest";
export const ANSWERING = "kev-1.0";
export const PENDING = ".aletha/.cache/usage/pending";

const DOCTOR = join(import.meta.dirname, "../../../../fixtures/decide/doctor-policy.json");
const BASE_POLICY = JSON.parse(readFileSync(DOCTOR, "utf8")) as object;

/** The source of turn `turn` of the synthetic session. */
export const sourceOf = (turn: number, session = SESSION_ID) =>
  `transcript:omp:${session}:turn:${String(turn)}`;

export interface Turn {
  readonly turn: number;
  readonly role: "human" | "agent";
  readonly text: string;
}

/** A normalized session of `turns`, all of one day. */
export const sessionOf = (turns: readonly Turn[], session = SESSION_ID) =>
  JSON.stringify({
    schema: 1,
    harness: "omp",
    session,
    turns: turns.map(({ turn, role, text }) => ({ turn, date: "2026-12-01", role, text })),
  });

/** A queue row as `correct add` writes it. */
export const row = (name: string, note: string, source: string) =>
  `${JSON.stringify({ date: "2026-11-03", class: name, source, note, rule: null })}\n`;

export const ROWS =
  row("missing-evidence", "Shipped with no proof.", "https://example.invalid/pull/1") +
  row("wrong-layer", "IO in the pure core.", "https://example.invalid/pull/2");

interface Setup {
  /** The loopback origin the policy names. */
  readonly url: string;
  readonly session?: string;
  /** null: no queue. */
  readonly queue?: string | null;
  /** Merged into the policy, on `main` and in the work tree. */
  readonly policy?: object;
  /** Default: the branch of ticket 7. */
  readonly branch?: string;
}

const scratch: string[] = [];

/** A repository on a ticket branch of an opted-in `main`, with an owner-only private session. */
export function transcriptRepo({ url, session, queue = ROWS, policy, branch }: Setup) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "aletha-transcript-")));
  scratch.push(home);
  const tree = join(home, "repo");
  mkdirSync(tree);
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: home,
    ALETHA_HOME: join(home, "state"),
    GIT_CONFIG_NOSYSTEM: "1",
    NO_COLOR: "1",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: tree, env, encoding: "utf8" }).trimEnd();
  const write = (path: string, text: string, mode = 0o644) => {
    const file = join(tree, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    chmodSync(file, mode);
  };
  initScratchGit({ cwd: tree, env, branch: "main", quiet: true });
  const decisionModel = { provider: "local", model: ALIAS, baseUrl: url };
  const own = { board: { repo: "acme/widgets" }, protectedPaths: [POLICY] };
  write(POLICY, JSON.stringify({ ...BASE_POLICY, ...own, decisionModel, ...policy }));
  write(".gitignore", ".aletha/.cache/\n");
  if (queue !== null) write(QUEUE, queue);
  mkdirSync(join(tree, ".aletha/evidence/7"), { recursive: true });
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", "base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  git("remote", "add", "origin", "git@github.com:acme/widgets.git");
  git("switch", "-qc", branch ?? "feature/7-transcript");
  if (session !== undefined) write(`${CACHE}/${SESSION}`, session, 0o600);
  const read = (path: string) => readFileSync(join(tree, path), "utf8");
  return { home, tree, env, git, write, read, staged: () => stagedCalls(tree) };
}

/** Commits `files` on `main`, as merged and fetched, and returns to the ticket branch; the SHA. */
export function mergeOnMain(
  { git, write }: ReturnType<typeof transcriptRepo>,
  message: string,
  files: Readonly<Record<string, string>>,
): string {
  const branch = git("branch", "--show-current");
  git("switch", "-q", "main");
  for (const [path, text] of Object.entries(files)) write(path, text);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-qm", message);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  const sha = git("rev-parse", "HEAD");
  git("switch", "-q", branch);
  return sha;
}

/** Runs `action` in this process as in the repository: its working directory, environment, output. */
export async function inRepo(
  { tree, env }: { readonly tree: string; readonly env: NodeJS.ProcessEnv },
  action: () => Promise<number>,
) {
  const out = { stdout: "", stderr: "" };
  const before = { cwd: process.cwd(), env: process.env, log: console.log, error: console.error };
  console.log = (...values: unknown[]) => void (out.stdout += `${format(...values)}\n`);
  console.error = (...values: unknown[]) => void (out.stderr += `${format(...values)}\n`);
  process.chdir(tree);
  process.env = env;
  try {
    return { code: await action(), ...out };
  } finally {
    process.env = before.env;
    process.chdir(before.cwd);
    Object.assign(console, { log: before.log, error: before.error });
  }
}

/** Every staged call as parsed JSON, by dispatch time; the raw text goes to no one. */
function stagedCalls(tree: string): Record<string, unknown>[] {
  const root = join(tree, PENDING);
  if (!existsSync(root)) return [];
  const calls = readdirSync(root).flatMap((binding) =>
    readdirSync(join(root, binding)).map((name) => {
      const [, line = ""] = readFileSync(join(root, binding, name), "utf8").split("\n");
      return JSON.parse(line) as Record<string, unknown>;
    }),
  );
  return calls.sort((a, b) => String(a.at).localeCompare(String(b.at)));
}

export interface Wire {
  readonly model: string;
  readonly state: string;
  readonly questions: Record<string, { readonly criteria?: Record<string, string> }>;
}

/** One request as the stub saw it: which step, about which human text. */
export interface Asked {
  readonly call: string;
  readonly headers: Readonly<Record<string, unknown>>;
  readonly body: string;
  readonly step: "screen" | "class";
  readonly human: string;
}

/** A status with a body, or a reply to send as JSON. */
export type Answer = { readonly status: number; readonly text: string } | object;

const usage = { input_tokens: 11, output_tokens: 3 };

/** The reply of the screening step at probability `noul`. */
export const screened = (noul: number, model = ANSWERING) => ({
  model,
  answers: { correction: { type: "noul", noul } },
  usage,
});

/** The reply of the class step: `forward` and `reverse` each picked at 0.9, companions at `fits`. */
export function classed(asked: Asked, forward: string, reverse = forward, fits = 0.9) {
  const { questions } = JSON.parse(asked.body) as Wire;
  const choice = (order: string, name: string) => ({
    type: "choice",
    choice: `class:${name}`,
    confidence: 0.6,
    probabilities: Object.fromEntries(
      Object.keys(questions[order]?.criteria ?? {}).map((option) => [
        option,
        option === `class:${name}` ? 0.9 : 0.1,
      ]),
    ),
  });
  const companion = { type: "noul", noul: fits };
  const answers = {
    forward: choice("forward", forward),
    forwardFits: companion,
    reverse: choice("reverse", reverse),
    reverseFits: companion,
  };
  return { model: ANSWERING, answers, usage };
}

const servers: ReturnType<typeof createServer>[] = [];

function send(res: ServerResponse, answer: Answer): void {
  if ("status" in answer && "text" in answer) {
    const { status, text } = answer as { status: number; text: string };
    // A redirect target that would show up as a second request, were it followed.
    res.writeHead(status, { Location: "/redirected", "Retry-After": "0" }).end(text);
  } else res.end(JSON.stringify(answer));
}

/** A System One stub on a port the OS picks; `answer` decides on each request in turn. */
export async function loopback(answer: (asked: Asked, index: number) => Answer | Promise<Answer>) {
  const seen: Asked[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.setEncoding("utf8").on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => {
      const state = body === "" ? {} : (JSON.parse((JSON.parse(body) as Wire).state) as object);
      const { human, note } = state as { human?: string; note?: string };
      const asked: Asked = {
        call: `${req.method ?? ""} ${req.url ?? ""}`,
        headers: req.headers,
        body,
        step: note === undefined ? "screen" : "class",
        human: note ?? human ?? "",
      };
      seen.push(asked);
      void Promise.resolve(answer(asked, seen.length - 1)).then((reply) => {
        send(res, reply);
      });
    });
  });
  servers.push(server);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (address === null || typeof address === "string") throw new Error("no port");
  return { url: `http://127.0.0.1:${String(address.port)}`, seen };
}

/** Closes every stub and removes every repository: run it after each test. */
export async function cleanup(): Promise<void> {
  for (const server of servers.splice(0)) {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
}
