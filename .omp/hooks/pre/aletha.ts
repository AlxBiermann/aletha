// Aletha adapter for omp: the same command guard, edit feedback, session-start record and stop
// gate the Claude Code hooks use.
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { checkCommand } from "../../../tools/hooks/command-guard.mjs";

// The stop gate's entry; it runs the vendored `aletha hook stop` of this checkout.
const STOP_SCRIPT = fileURLToPath(new URL("../../../tools/hooks/stop.mjs", import.meta.url));
// The edit hook's entry; it runs the vendored `aletha hook edit` of this checkout.
const EDIT_SCRIPT = fileURLToPath(new URL("../../../tools/hooks/edit.mjs", import.meta.url));
// The session-start hook's entry; it runs the vendored `aletha hook start` of this checkout.
const START_SCRIPT = fileURLToPath(new URL("../../../tools/hooks/start.mjs", import.meta.url));
/** The tools whose result the edit hook reads; `ast_edit` only previews, it writes nothing. */
const EDIT_TOOLS = new Set(["edit", "write"]);

/**
 * `input` with its `path` and `paths` resolved against the session's `cwd`: the bundle runs in
 * this checkout's top level and would resolve a relative path there.
 */
function absolutePaths(input: Record<string, unknown>, cwd: string): Record<string, unknown> {
  const absolute = (path: unknown) => (typeof path === "string" ? resolve(cwd, path) : path);
  const { path, paths } = input;
  return {
    ...input,
    ...(path === undefined ? {} : { path: absolute(path) }),
    ...(Array.isArray(paths) ? { paths: paths.map(absolute) } : {}),
  };
}

type StopVerdict = { block: false } | { block: true; reason: string };

/** The launcher's verdict (`{"block":true,"reason":…}` or `{"block":false}`), or null for none. */
function parseVerdict(stdout: string): StopVerdict | null {
  try {
    const value = JSON.parse(stdout) as { block?: unknown; reason?: unknown };
    if (value.block === false) return { block: false };
    if (value.block === true && typeof value.reason === "string") {
      return { block: true, reason: value.reason };
    }
  } catch {
    // Not JSON: no verdict.
  }
  return null;
}

/** The launcher's `{"additionalContext":…}`, or null when it has nothing to say. */
function parseContext(stdout: string): string | null {
  try {
    const value = JSON.parse(stdout) as { additionalContext?: unknown };
    return typeof value.additionalContext === "string" ? value.additionalContext : null;
  } catch {
    return null;
  }
}

export default function aletha(pi: ExtensionAPI): void {
  pi.on("tool_call", (event) => {
    if (event.toolName !== "bash") return undefined;
    const verdict = checkCommand(String(event.input.command ?? ""));
    if (verdict.allowed) return undefined;
    return { block: true, reason: verdict.reason ?? "Blocked by the Aletha command guard." };
  });

  // Synchronous on purpose: an async handler is abandoned after omp's 30 s handler budget, while
  // the gate may need its 150 s budget (`.aletha/gate.json`). Advisory continuations, capped at 8
  // by omp, give a loop a second end next to the Aletha loop guard. The session file lets the stop
  // hook record the session's token usage on a ticket branch (docs/architecture/usage.md).
  pi.on("session_stop", (event, ctx) => {
    const input = {
      stop_hook_active: event.stop_hook_active,
      session_id: ctx.sessionManager.getSessionId(),
      session_file: ctx.sessionManager.getSessionFile(),
    };
    const result = spawnSync("node", [STOP_SCRIPT, "--harness", "omp"], {
      cwd: ctx.cwd,
      input: JSON.stringify(input),
      encoding: "utf8",
      timeout: 180_000,
    });
    const verdict = parseVerdict(result.stdout ?? "");
    if (verdict?.block === false) return undefined;
    if (verdict !== null) return { continue: true, additionalContext: verdict.reason };
    // No verdict: hold a fresh stop with the cause, as the launcher does when the bundle gives none.
    if (event.stop_hook_active === true) return undefined;
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    const cause =
      result.error?.message ?? `exit ${String(result.status)}\n${output || "(no output)"}`;
    return {
      continue: true,
      additionalContext: `The Aletha stop gate (tools/hooks/stop.mjs) gave no verdict: ${cause}`,
    };
  });

  // After an edit or write: format, lint and ratchet on the edited files, as context for the agent.
  // Synchronous like the stop gate; the launcher ends the bundle below this 30 s limit.
  pi.on("tool_result", (event, ctx) => {
    if (!EDIT_TOOLS.has(event.toolName)) return undefined;
    const input = {
      toolName: event.toolName,
      input: absolutePaths(event.input, ctx.cwd),
      isError: event.isError,
    };
    const result = spawnSync("node", [EDIT_SCRIPT, "--harness", "omp"], {
      input: JSON.stringify(input),
      encoding: "utf8",
      timeout: 30_000,
    });
    const context = parseContext(result.stdout ?? "");
    return context === null ? undefined : { additionalContext: context };
  });

  // When a session starts or omp switches to another (new, resume, fork): record the work tree it
  // starts on, so the stop hook can tell whether the session changed anything. Synchronous, so the
  // record is there before the first tool runs; the result is ignored, a start hook never blocks.
  // Not for a subagent (`ctx.agent.kind` "sub", omp's extensions.md): omp runs the extension in
  // every subagent session too, but `session_stop` never fires there, so its record would only
  // hold up the spawn.
  type StartContext = {
    cwd: string;
    agent: { kind: string };
    sessionManager: { getSessionId(): string };
  };
  const recordStart = (ctx: StartContext): void => {
    if (ctx.agent.kind === "sub") return;
    spawnSync("node", [START_SCRIPT, "--harness", "omp"], {
      cwd: ctx.cwd,
      input: JSON.stringify({ session_id: ctx.sessionManager.getSessionId() }),
      encoding: "utf8",
      timeout: 30_000,
    });
  };
  pi.on("session_start", (_event, ctx) => {
    recordStart(ctx);
  });
  pi.on("session_switch", (_event, ctx) => {
    recordStart(ctx);
  });
}
