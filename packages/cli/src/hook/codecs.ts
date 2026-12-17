import type { StopInput } from "@aletha/core";

/** The harnesses `aletha hook stop --harness` speaks to. */
export const HARNESSES = ["claude", "omp", "cursor", "codex"] as const;
export type Harness = (typeof HARNESSES)[number];

/** The stop hook's verdict before a codec renders it. */
export type StopVerdict =
  { readonly block: false } | { readonly block: true; readonly reason: string };

/**
 * A stop as a codec reads it: the loop guard's input, plus `aborted` when the harness says the user
 * stopped the agent. Such a stop is allowed before anything is judged: the gate does not run and
 * the guard's state is removed.
 */
interface HarnessStop extends StopInput {
  readonly aborted?: true | undefined;
}

/** One harness's stop-hook contract: its stdin as a neutral stop, a verdict as its stdout. */
interface StopCodec {
  readonly parse: (stdin: string) => HarnessStop;
  readonly render: (verdict: StopVerdict) => string;
}

/** Only the edit hook distinguishes malformed JSON from a valid non-object. */
export function decodeHookInput(
  stdin: string,
): Record<string, unknown> | "no JSON" | "no JSON object" {
  let value: unknown;
  try {
    value = JSON.parse(stdin);
  } catch (error) {
    if (error instanceof SyntaxError) return "no JSON";
    throw error;
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : "no JSON object";
}

/** Codecs read unusable stdin as `{}`. The edit hook can pass its already decoded event. */
export function hookObject(stdin: string | Record<string, unknown>): Record<string, unknown> {
  const input = typeof stdin === "string" ? decodeHookInput(stdin) : stdin;
  return typeof input === "string" ? {} : input;
}

/** `value` as JSON on one line: every harness here reads one JSON object from stdout. */
function line(value: object): string {
  return `${JSON.stringify(value)}\n`;
}

/**
 * The fields Claude Code's and Codex's Stop input and omp's `session_stop` event share:
 * `stop_hook_active` (a boolean, else absent) as `active`, `session_id` (a non-empty string, else
 * absent) as `session`.
 */
function parseStopHookActive(stdin: string): HarnessStop {
  const input = hookObject(stdin);
  const active = input.stop_hook_active;
  const session = input.session_id;
  return {
    active: typeof active === "boolean" ? active : undefined,
    session: typeof session === "string" && session !== "" ? session : undefined,
  };
}

/**
 * Cursor's `stop` input (https://cursor.com/docs/hooks, "stop" and "Common schema"): `loop_count`
 * (the follow-ups the stop hook already triggered, from 0; a non-negative integer, else absent)
 * gives `active` = `loop_count > 0`; `conversation_id` (stable across turns) is `session`;
 * `status: "aborted"` (the user stopped the agent) is `aborted`. `completed` and `error` are gated.
 */
function parseCursor(stdin: string): HarnessStop {
  const input = hookObject(stdin);
  const loops = input.loop_count;
  const counted = typeof loops === "number" && Number.isInteger(loops) && loops >= 0;
  const session = input.conversation_id;
  return {
    active: counted ? loops > 0 : undefined,
    session: typeof session === "string" && session !== "" ? session : undefined,
    aborted: input.status === "aborted" ? true : undefined,
  };
}

/**
 * Claude Code (https://code.claude.com/docs/en/hooks, "Stop decision control"): a block is
 * `{"decision":"block","reason":…}` on stdout; to allow, print nothing.
 */
const claude: StopCodec = {
  parse: parseStopHookActive,
  render: (verdict) => (verdict.block ? line({ decision: "block", reason: verdict.reason }) : ""),
};

/**
 * omp, through the extension that calls the hook from its `session_stop` handler (in this repo
 * `.omp/hooks/pre/aletha.ts`, through its launcher `tools/hooks/stop.mjs --harness omp`):
 * `{"block":true,"reason":…}` or `{"block":false}`.
 */
const omp: StopCodec = {
  parse: parseStopHookActive,
  render: (verdict) =>
    line(verdict.block ? { block: true, reason: verdict.reason } : { block: false }),
};

/**
 * Cursor (https://cursor.com/docs/hooks, "stop"): a non-empty `followup_message` is submitted as
 * the next user message, which keeps the agent going; `{}` lets it stop.
 */
const cursor: StopCodec = {
  parse: parseCursor,
  render: (verdict) => line(verdict.block ? { followup_message: verdict.reason } : {}),
};

/**
 * Codex (https://learn.chatgpt.com/docs/hooks, "Stop"): `{"decision":"block","reason":…}` makes
 * Codex continue with `reason` as a new prompt; stdout must be JSON on exit 0, so allow is `{}`.
 */
const codex: StopCodec = {
  parse: parseStopHookActive,
  render: (verdict) => line(verdict.block ? { decision: "block", reason: verdict.reason } : {}),
};

export const CODECS: Readonly<Record<Harness, StopCodec>> = { claude, omp, cursor, codex };
