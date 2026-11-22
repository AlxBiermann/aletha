import type { StopInput } from "@trellis/core";

/** The harnesses `trellis hook stop --harness` speaks to. */
export const HARNESSES = ["claude", "omp"] as const;
export type Harness = (typeof HARNESSES)[number];

/** The stop hook's verdict before a codec renders it. */
export type StopVerdict =
  { readonly block: false } | { readonly block: true; readonly reason: string };

/** One harness's stop-hook contract: its stdin as a neutral stop, a verdict as its stdout. */
interface StopCodec {
  readonly parse: (stdin: string) => StopInput;
  readonly render: (verdict: StopVerdict) => string;
}

/** stdin as a JSON object; empty input, invalid JSON, an array or a scalar read as `{}`. */
function hookObject(stdin: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(stdin);
  } catch {
    return {};
  }
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * The fields Claude Code's Stop input and omp's `session_stop` event share: `stop_hook_active`
 * (a boolean, else absent) as `active`, `session_id` (a non-empty string, else absent) as `session`.
 */
function parseStopHookActive(stdin: string): StopInput {
  const input = hookObject(stdin);
  const active = input.stop_hook_active;
  const session = input.session_id;
  return {
    active: typeof active === "boolean" ? active : undefined,
    session: typeof session === "string" && session !== "" ? session : undefined,
  };
}

/**
 * Claude Code (https://code.claude.com/docs/en/hooks, "Stop decision control"): a block is
 * `{"decision":"block","reason":…}` on stdout; to allow, print nothing.
 */
const claude: StopCodec = {
  parse: parseStopHookActive,
  render: (verdict) =>
    verdict.block ? `${JSON.stringify({ decision: "block", reason: verdict.reason })}\n` : "",
};

/**
 * omp, through the extension that calls the hook from its `session_stop` handler
 * (`.omp/hooks/pre/trellis.ts`, the contract of Stage 0's `stop.mjs --harness omp`):
 * `{"block":true,"reason":…}` or `{"block":false}`.
 */
const omp: StopCodec = {
  parse: parseStopHookActive,
  render: (verdict) =>
    `${JSON.stringify(verdict.block ? { block: true, reason: verdict.reason } : { block: false })}\n`,
};

export const CODECS: Readonly<Record<Harness, StopCodec>> = { claude, omp };
