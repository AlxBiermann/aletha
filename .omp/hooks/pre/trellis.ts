// Trellis adapter for omp: the same command guard and stop gate the Claude Code hooks use.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { checkCommand } from "../../../tools/hooks/command-guard.mjs";

const STOP_SCRIPT = fileURLToPath(new URL("../../../tools/hooks/stop.mjs", import.meta.url));

interface StopVerdict {
  block: boolean;
  reason?: string;
}

function parseVerdict(stdout: string): StopVerdict {
  try {
    const verdict = JSON.parse(stdout) as StopVerdict;
    return verdict.block === true && typeof verdict.reason === "string"
      ? verdict
      : { block: false };
  } catch {
    return { block: false };
  }
}

export default function trellis(pi: ExtensionAPI): void {
  pi.on("tool_call", (event) => {
    if (event.toolName !== "bash") return undefined;
    const verdict = checkCommand(String(event.input.command ?? ""));
    if (verdict.allowed) return undefined;
    return { block: true, reason: verdict.reason ?? "Blocked by the Trellis command guard." };
  });

  // Synchronous on purpose: an async handler is abandoned after omp's 30 s handler budget, while
  // the gate may need up to the 150 s that stop.mjs allows it.
  pi.on("session_stop", (event, ctx) => {
    const result = spawnSync("node", [STOP_SCRIPT, "--harness", "omp"], {
      cwd: ctx.cwd,
      input: JSON.stringify({ stop_hook_active: event.stop_hook_active }),
      encoding: "utf8",
      timeout: 180_000,
    });
    const verdict = parseVerdict(result.stdout ?? "");
    if (!verdict.block) return undefined;
    return { continue: true, additionalContext: verdict.reason };
  });
}
