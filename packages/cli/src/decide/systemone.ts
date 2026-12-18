import { scheduler } from "node:timers/promises";
import {
  parseDecisionResponse,
  type DecisionRequest,
  type DecisionResult,
  type Policy,
} from "@aletha/core";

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

type Advice = DecisionResult | { skipped: string };
const BACKOFF: readonly number[] = [1000, 2000];

async function answer(
  target: Target,
  request: DecisionRequest,
  response: Response,
): Promise<Advice> {
  try {
    const input: unknown = await response.json();
    const result = parseDecisionResponse(request, input);
    // Answer labels and legends must already match the request. The answering model is
    // the only free text returned by the peer.
    if (
      !result ||
      target.acceptsModel?.(result.model) === false ||
      (request.state !== "" && result.model.includes(request.state))
    ) {
      return { skipped: "invalid response" };
    }
    return result;
  } catch (error) {
    return { skipped: error instanceof SyntaxError ? "invalid JSON" : "body read failed" };
  }
}

async function send(
  target: Target,
  request: DecisionRequest,
  fetcher: typeof fetch,
  signal: AbortSignal,
): Promise<Advice> {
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
    const response = await fetcher(target.url, { ...init, body });
    signal.throwIfAborted();
    if (response.ok) return answer(target, request, response);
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
export async function systemOne(
  target: Target,
  request: DecisionRequest,
  fetcher: typeof fetch,
): Promise<Advice> {
  const controller = new AbortController();
  const { signal } = controller;
  const timeout = scheduler.wait(10_000, { signal }).then(() => {
    controller.abort();
    return { skipped: "timeout" };
  });
  try {
    return await Promise.race([timeout, send(target, request, fetcher, signal)]);
  } catch (error) {
    return {
      skipped:
        signal.aborted || (error instanceof DOMException && error.name === "TimeoutError")
          ? "timeout"
          : "network error",
    };
  } finally {
    controller.abort();
  }
}
