// Trellis adapter for omp: the same command guard and stop gate the Claude Code hooks use.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { checkCommand } from "../../../tools/hooks/command-guard.mjs";

// The stop gate's entry; it runs the vendored `trellis hook stop` of this checkout.
const STOP_SCRIPT = fileURLToPath(new URL("../../../tools/hooks/stop.mjs", import.meta.url));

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

export default function trellis(pi: ExtensionAPI): void {
  pi.on("tool_call", (event) => {
    if (event.toolName !== "bash") return undefined;
    const verdict = checkCommand(String(event.input.command ?? ""));
    if (verdict.allowed) return undefined;
    return { block: true, reason: verdict.reason ?? "Blocked by the Trellis command guard." };
  });

  // Synchronous on purpose: an async handler is abandoned after omp's 30 s handler budget, while
  // the gate may need its 150 s budget (`.trellis/gate.json`). Advisory continuations, capped at 8
  // by omp, give a loop a second end next to the Trellis loop guard.
  pi.on("session_stop", (event, ctx) => {
    const input = {
      stop_hook_active: event.stop_hook_active,
      session_id: ctx.sessionManager.getSessionId(),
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
      additionalContext: `The Trellis stop gate (tools/hooks/stop.mjs) gave no verdict: ${cause}`,
    };
  });
}
