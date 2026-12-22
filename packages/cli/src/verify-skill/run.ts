import { createHash } from "node:crypto";
import {
  VERIFY_DOCTOR_STEP,
  VERIFY_STOP_STEP,
  verifyChildMessageSchema,
  verifyCommandLine,
  verifyRunSteps,
  verifyVerdict,
} from "@aletha/core";
import type {
  EvidenceArtifact,
  VerifyChildMessage,
  VerifySessionDriver,
  VerifyVerdict,
} from "@aletha/core";
import type { GroupExit } from "../process/index.ts";
import { answerCall, ending, runCommand } from "./calls.ts";
import type { HostReply, HostSpec } from "./host.ts";
import { RunOutput } from "./output.ts";
import {
  CLOSE_SECONDS,
  RunResources,
  SYSTEM_CLOCK,
  closeSessionNow,
  guardSignals,
  startGroup,
} from "./process.ts";
import type { Clock } from "./process.ts";
import { RunDirs } from "./run-dirs.ts";
import { record } from "./scope.ts";
import type { CallScope, RunState, AlethaCli } from "./scope.ts";
import type { VerifyTarget } from "./target.ts";

/**
 * Caller variables the skill's process and its commands keep: what a shell, Node, a package
 * manager, the locale and Playwright need. Everything else stays out, tokens above all
 * (`GH_TOKEN`, `GITHUB_TOKEN` and the other names the proof environment drops), the App's
 * `ALETHA_*` and a hook's `GIT_*`; `ALETHA_PLAYWRIGHT` (where `drive web` finds Playwright)
 * passes, and so do the way out of a sandbox (`NO_PROXY`, the CA bundles, and `PROXY_URLS`
 * without credentials).
 */
const PASSED = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TZ",
  "TERM",
  "LANG",
  "CI",
  "PNPM_HOME",
  "COREPACK_HOME",
  "NODE_COMPILE_CACHE",
  "PLAYWRIGHT_BROWSERS_PATH",
  "ALETHA_PLAYWRIGHT",
  // Where `drive mobile` finds `adb`, and which server that one asks for its devices.
  "ANDROID_HOME",
  "ANDROID_SDK_ROOT",
  "ANDROID_ADB_SERVER_PORT",
  // The CA bundles Node, OpenSSL, curl, Python's requests and git trust: a sandbox's proxy may
  // sign with its own CA (#591).
  "NODE_EXTRA_CA_CERTS",
  "SSL_CERT_FILE",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "GIT_SSL_CAINFO",
  "NO_PROXY",
  "no_proxy",
]);

/** The proxy a sandbox routes its traffic through: a URL, which can hold a user and password. */
const PROXY_URLS = ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy"];

/** Whether a proxy URL (its scheme may be missing) holds a user name or a password. */
const hasCredentials = (value: string | undefined): boolean => value?.includes("@") === true;

/**
 * The line that names the proxy variables of `env` a run does not pass on because their URL holds
 * credentials, which the run's output could carry into the evidence; null when there is none.
 */
export function withheldProxyLine(env: NodeJS.ProcessEnv): string | null {
  const withheld = PROXY_URLS.filter((name) => hasCredentials(env[name]));
  if (withheld.length === 0) return null;
  return `${withheld.join(", ")} not passed on: a proxy URL with credentials could end up in the output; set one without a user name and password`;
}

/** The environment of a run and of the session close of `aletha verify cleanup`: the passed variables of `env`, colour off. */
export function runEnvironment(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const kept = Object.entries(env).filter(
    ([key, value]) =>
      value !== undefined &&
      (PASSED.has(key) ||
        key.startsWith("LC_") ||
        /^XDG_[A-Z]+_HOME$/.test(key) ||
        (PROXY_URLS.includes(key) && !hasCredentials(value))),
  );
  return { ...Object.fromEntries(kept), NO_COLOR: "1", FORCE_COLOR: "0" };
}

/**
 * The database URLs a skill's run gets besides `runEnvironment`, for `aletha drive db
 * --postgres-env`: whoever starts the run names the variable `ALETHA_DB_…` on purpose. No other
 * use of that environment (a factory's agent, a terminal of `drive tty`) gets them.
 */
function databaseUrls(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const named = Object.entries(env).filter(([key]) => /^ALETHA_DB_[A-Z0-9_]+$/.test(key));
  return Object.fromEntries(named);
}

/**
 * A run to start: the skill and app, the feature (null: doctor only), the budget, the CLI, and the
 * clock the budget and the waits of the run's calls come from (default: the system's); the browser
 * close after the run keeps its own wall-clock limit.
 */
export interface VerifyRunOptions {
  readonly feature: string | null;
  readonly timeoutSeconds: number;
  readonly cli: AlethaCli;
  readonly clock?: Clock;
}

/**
 * The result of one run, built in one place (`runVerify`) and printed by `printVerdict`; a later
 * `--record` (#370) writes its run record from a passing one.
 */
export interface VerifyRunResult {
  readonly skill: string;
  readonly feature: string | null;
  readonly session: string | null;
  readonly verdict: VerifyVerdict;
  /** What the run's `drive web` calls wrote (`RunState.artifacts`), printed before the verdict. */
  readonly artifacts: readonly EvidenceArtifact[];
  /** The skill's process was killed, by the system or at the end of the budget. */
  readonly killed: boolean;
}

/**
 * A step's end as the child reports it: resolved, or failed with an error the runner records
 * unless it recorded it already (`ctx.fail`, a failed `expect`).
 */
function onEnd(state: RunState, end: Extract<VerifyChildMessage, { type: "end" }>): void {
  if (end.error === null) state.resolved.push(end.step);
  else if (!end.recorded) record(state, end.step, end.error);
}

/** Applies one message of the skill's process to the state; a call is answered asynchronously. */
function onMessage(
  scope: CallScope,
  raw: unknown,
  answer: (id: number, call: unknown) => void,
): void {
  const parsed = verifyChildMessageSchema.safeParse(raw);
  const { state, output } = scope;
  if (!parsed.success) {
    const step = state.current ?? VERIFY_DOCTOR_STEP;
    record(state, step, "the skill's process sent a message the runner does not know");
    return;
  }
  const message: VerifyChildMessage = parsed.data;
  switch (message.type) {
    case "output":
      output.foreign(message.stream, message.text);
      return;
    case "begin":
      state.current = message.step;
      return;
    case "end":
      onEnd(state, message);
      return;
    case "launched":
      state.url = message.url;
      return;
    case "call":
      answer(message.id, message.call);
      return;
    case "done":
      state.done = true;
  }
}

/** Starts the skill's process (`aletha verify host`) and resolves once it ended. */
async function runChild(scope: CallScope, spec: HostSpec): Promise<GroupExit> {
  const { child, ended } = startGroup(
    scope.cli.node,
    [scope.cli.script, "verify", "host"],
    { cwd: spec.root, env: scope.env, stdio: ["ignore", "pipe", "pipe", "ipc"] },
    scope,
  );
  if (child === null) return ended;
  const pending = new Set<Promise<void>>();
  const answer = (id: number, call: unknown): void => {
    const replied = answerCall(scope, call)
      .catch((error: unknown) => {
        const reason = error instanceof Error ? error.message : String(error);
        const step = scope.state.current ?? VERIFY_DOCTOR_STEP;
        const message = record(scope.state, step, `the runner could not answer: ${reason}`);
        return { ok: false, message };
      })
      .then((reply) => {
        const message: HostReply = { type: "reply", id, ...reply };
        if (child.connected) child.send(message);
      });
    pending.add(replied);
    void replied.finally(() => pending.delete(replied));
  };
  child.stdout?.setEncoding("utf8").on("data", (text: string) => {
    scope.output.foreign("stdout", text);
  });
  child.stderr?.setEncoding("utf8").on("data", (text: string) => {
    scope.output.foreign("stderr", text);
  });
  child.on("message", (raw: unknown) => {
    onMessage(scope, raw, answer);
  });
  child.send(spec);
  const exit = await ended;
  await scope.resources.stopAll();
  scope.resources.killAll();
  await Promise.all(pending);
  return exit;
}

/**
 * The browser session of a drive: `<skill name>-<feature>-<8 hex>`, the hex from the real paths of
 * the skill folder and the root. Playwright keys a session by its name within one Playwright
 * install, so two folders driven with the same install (two copies of a skill, two fixtures of one
 * name) would otherwise share and close each other's browser; the same skill and root keep their
 * name, and with it their output directory, across runs (#514).
 */
function runSession(target: VerifyTarget, feature: string): string {
  const hash = createHash("sha256").update(`${target.skill}\0${target.root}`);
  return `${target.lint.name}-${feature}-${hash.digest("hex").slice(0, 8)}`;
}

/** What each driver's session is, for the title of its close block. */
const SESSION_NAMES: Readonly<Record<VerifySessionDriver, string>> = {
  web: "browser",
  http: "HTTP",
  tty: "terminal",
  mobile: "mobile",
};

/**
 * Closes the run's session (`runSession`) in every driver it used through `ctx.aletha`, once a run
 * got to launch, so no browser, terminal or cookie outlives it, and always in the browser, which a
 * driver can open through `ctx.run` as well. A session that is not open is no error.
 */
async function closeSessions(scope: CallScope, session: string): Promise<void> {
  const drivers = new Set<VerifySessionDriver>([...scope.state.drivers, "web"]);
  for (const driver of drivers) await closeSession(scope, session, driver);
}

/**
 * Closes `session` in one driver. A failed close fails the step `stop` when the run used the
 * driver; otherwise (no Playwright for a skill that needs none) its transcript shows why.
 */
async function closeSession(
  scope: CallScope,
  session: string,
  driver: VerifySessionDriver,
): Promise<void> {
  const args = ["drive", driver, "close", "--session", session];
  const title = `close the ${SESSION_NAMES[driver]} session`;
  const closing = { ...scope, budget: AbortSignal.timeout(CLOSE_SECONDS * 1000) };
  const result = await runCommand(closing, scope.cli.node, [scope.cli.script, ...args]);
  const line = verifyCommandLine("aletha", args);
  const end = ending(result);
  scope.output.block(title, line, result.out, end);
  const failed = result.error !== null || result.code !== 0;
  if (failed && scope.state.drivers.has(driver)) {
    record(scope.state, VERIFY_STOP_STEP, `${title}: ${line} ended with ${end}`);
  }
}

/** The report of the run, on stdout; it starts with the proxy variables the run leaves out. */
function runOutput(state: RunState, feature: string | null): RunOutput {
  const output = new RunOutput(
    (text) => process.stdout.write(text),
    () => state.url,
  );
  const withheld = withheldProxyLine(process.env);
  const command = feature === null ? "doctor" : "drive";
  if (withheld !== null) output.line(`verify ${command}: ${withheld}`);
  return output;
}

/**
 * Runs the skill's doctor, and for a feature also launch, the driver and stop, in a child process
 * of its own process group with the minimal environment, the budget and the run's cleanup: the
 * driver sessions closed and the temp dirs removed, also on failure, timeout and a signal (a
 * SIGKILL leaves both to `aletha verify cleanup`, which the process record names them to). The
 * verdict comes from what this process observed (`verifyVerdict`), never from the skill's output.
 */
export async function runVerify(
  target: VerifyTarget,
  options: VerifyRunOptions,
): Promise<VerifyRunResult> {
  const { feature, clock = SYSTEM_CLOCK } = options;
  const session = feature === null ? null : runSession(target, feature);
  const env = { ...runEnvironment(process.env), ...databaseUrls(process.env) };
  const state: RunState = {
    steps: verifyRunSteps(feature),
    resolved: [],
    failures: [],
    current: null,
    done: false,
    url: null,
    drivers: new Set(),
    artifacts: [],
  };
  const resources = new RunResources((pid, command) => {
    const problem = dirs.addGroup(pid, command);
    if (problem !== null) record(state, state.current ?? VERIFY_DOCTOR_STEP, problem);
  });
  const recorded = session === null ? null : { name: session, cwd: target.root, drivers: [] };
  const dirs = new RunDirs(target.skill, resources, recorded);
  const release = guardSignals(resources, () => {
    const used = dirs.usedSession();
    if (used !== null) closeSessionNow(options.cli, used, env);
  });
  const budget = clock.after(options.timeoutSeconds * 1000);
  const output = runOutput(state, feature);
  const scope = { cli: options.cli, root: target.root, env, dirs, clock };
  const callScope: CallScope = { ...scope, state, resources, budget, output };
  const drivers = target.lint.features.map(({ id }) => ({ id, file: `drivers/${id}.mjs` }));
  const spec: HostSpec = {
    type: "start",
    skill: target.skill,
    root: target.root,
    feature,
    session,
    drivers,
  };
  let exit: GroupExit;
  let timedOutAfter: number | null;
  try {
    exit = await runChild(callScope, spec);
    timedOutAfter = budget.aborted ? options.timeoutSeconds : null;
    output.flush();
    const launched = state.current !== null && state.current !== VERIFY_DOCTOR_STEP;
    if (session !== null && launched) await closeSessions(callScope, session);
  } finally {
    resources.killAll();
    resources.removeTempDirs();
    release();
  }
  const verdict = verifyVerdict({ ...state, exit, timedOutAfter });
  const { artifacts } = state;
  const killed = timedOutAfter !== null || exit.signal !== null;
  return { skill: target.lint.name, feature, session, verdict, artifacts, killed };
}

/**
 * Prints the run's artifact lines (`RunState.artifacts`), then the verdict as the run's last
 * lines; returns the exit code. Only the runner writes at column 0, so `evidence artifacts` can
 * trust these lines.
 */
export function printVerdict(result: VerifyRunResult, featureCount: number): number {
  const { skill, feature, verdict } = result;
  for (const { kind, path } of result.artifacts) console.log(`artifact: ${kind} ${path}`);
  if (verdict.pass) {
    console.log(
      feature === null
        ? `verify doctor ok: ${skill} (${String(featureCount)} feature(s))`
        : `verify drive ${feature}: ok`,
    );
    return 0;
  }
  for (const { step, message } of verdict.failures) console.log(`✖ ${step}: ${message}`);
  console.log(
    feature === null ? `verify doctor failed: ${skill}` : `verify drive ${feature}: failed`,
  );
  return 1;
}
