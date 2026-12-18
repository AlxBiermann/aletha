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
  readonly direct?: (body: string) => object;
}

export type Provider = (
  config: NonNullable<Policy["decisionModel"]>,
  env: NodeJS.ProcessEnv,
) => Target | undefined;

type Advice = DecisionResult | { skipped: string };
const BACKOFF: readonly number[] = [1000, 2000];

async function answer(request: DecisionRequest, response: Response): Promise<Advice> {
  try {
    const input: unknown = await response.json();
    return parseDecisionResponse(request, input) ?? { skipped: "invalid response" };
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
  const body = JSON.stringify(request);
  const init = {
    method: "POST",
    redirect: "manual",
    credentials: "omit",
    headers: { "Content-Type": "application/json", ...target.headers },
    ...(target.direct && { dispatcher: target.direct(body) }),
    body,
    signal,
  } as const;
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const response = await fetcher(target.url, init);
    if (response.ok) return answer(request, response);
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
