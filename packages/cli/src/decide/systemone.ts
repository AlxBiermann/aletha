import { scheduler } from "node:timers/promises";
import {
  parseDecisionResponse,
  parseDecisionUsage,
  type DecisionRequest,
  type DecisionResult,
  type DecisionUsage,
  type Policy,
} from "@aletha/core";
import { echoed, type Dispatches } from "./usage.ts";

interface Target {
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly acceptsModel?: (name: string) => boolean;
  readonly direct?: (body: Uint8Array) => object;
}

export type Provider = (
  config: NonNullable<Policy["decisionModel"]>,
  env: NodeJS.ProcessEnv,
) => Target | undefined;

interface Call {
  readonly target: Target;
  readonly request: DecisionRequest;
  readonly fetcher: typeof fetch;
  /** Accounting only: it never sees the request or a reply, and changes no step below. */
  readonly usage: Dispatches | undefined;
}

type Advice = DecisionResult | { skipped: string };
const BACKOFF: readonly number[] = [1000, 2000];

function accepts({ target, request }: Call, model: string): boolean {
  return (
    target.acceptsModel?.(model) !== false &&
    (request.state === "" || !model.includes(request.state))
  );
}

/** A measurement needs no matching answer, but a model that is none of the caller's text. */
function measured(call: Call, input: unknown): DecisionUsage | undefined {
  const reported = parseDecisionUsage(input);
  if (!reported || !accepts(call, reported.model)) return undefined;
  const { target, request } = call;
  return echoed(reported.model, [target.headers, request.state, request.questions])
    ? undefined
    : reported;
}

async function answer(call: Call, response: Response): Promise<Advice> {
  try {
    const input: unknown = await response.json();
    if (call.usage) call.usage.close(measured(call, input));
    const result = parseDecisionResponse(call.request, input);
    // Answer labels and legends must already match the request. The answering model is
    // the only free text returned by the peer.
    if (!result || !accepts(call, result.model)) return { skipped: "invalid response" };
    return result;
  } catch (error) {
    return { skipped: error instanceof SyntaxError ? "invalid JSON" : "body read failed" };
  }
}

async function send(call: Call, signal: AbortSignal): Promise<Advice> {
  const { target, request, fetcher, usage } = call;
  const bytes = new TextEncoder().encode(JSON.stringify(request));
  const init = {
    method: "POST",
    redirect: "manual",
    credentials: "omit",
    headers: { "Content-Type": "application/json", ...target.headers },
    ...(target.direct && { dispatcher: target.direct(bytes) }),
    duplex: "half",
    signal,
  } as const;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    // A replayable body lets Node fetch silently resend a POST on HTTP 421. Only this
    // loop may initiate a retry, with a fresh one-shot body each time.
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    });
    // Only here does a POST leave: one dispatch per attempt, none for a skip before it.
    usage?.open();
    const response = await fetcher(target.url, { ...init, body });
    signal.throwIfAborted();
    if (response.ok) return answer(call, response);
    usage?.close();
    // Never consume an error page or wait for the other end to acknowledge cancellation.
    void response.body?.cancel().catch(() => undefined);
    const status = response.status;
    const delay = BACKOFF[attempt];
    if ((status !== 429 && status !== 529) || delay === undefined) {
      return { skipped: `HTTP ${String(status)}` };
    }
    await scheduler.wait(delay, { signal });
  }
}

/** One deadline across retries, backoff and body reads, even if a transport ignores abort. */
export async function systemOne(call: Call): Promise<Advice> {
  const controller = new AbortController();
  const { signal } = controller;
  const timeout = scheduler.wait(10_000, { signal }).then(() => {
    controller.abort();
    return { skipped: "timeout" };
  });
  try {
    return await Promise.race([timeout, send(call, signal)]);
  } catch (error) {
    return {
      skipped:
        signal.aborted || (error instanceof DOMException && error.name === "TimeoutError")
          ? "timeout"
          : "network error",
    };
  } finally {
    controller.abort();
    // A dispatch still open has no trustworthy report. A reply after this settles nothing.
    call.usage?.close();
  }
}
