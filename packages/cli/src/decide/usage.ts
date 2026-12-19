import { randomUUID } from "node:crypto";
import {
  advisoryUsageLine,
  UsageFileError,
  type AdvisoryUsage,
  type DecisionUsage,
} from "@aletha/core";

type WithoutTicket<T> = T extends unknown ? Omit<T, "schema" | "issue"> : never;

/**
 * One POST that left the process, as #1124 records a call. The ticket is the recorder's to
 * add. Never a request, an answer, an address, a credential or a reason.
 */
export type DispatchUsage = WithoutTicket<AdvisoryUsage>;

/** A throw, or a rejection of what it returns, never reaches the advice. It is not awaited. */
export type DispatchObserver = (usage: DispatchUsage) => unknown;

export interface Dispatches {
  /** A POST leaves now. Its ID is random: not from content, the reply, a session or the time. */
  open(): void;
  /** At most once per dispatch. Without a trustworthy report the usage is unknown, never zero. */
  close(reported?: DecisionUsage): void;
}

/**
 * A well-shaped model ID can still be a piece of what the caller sent: its key, its state or a
 * question's name or text. Any occurrence counts, so a real ID quoted there reads as unknown.
 */
export function echoed(model: string, sent: unknown): boolean {
  if (typeof sent === "string") return sent.includes(model);
  if (typeof sent !== "object" || sent === null) return false;
  return Object.entries(sent).some(([name, value]) => name.includes(model) || echoed(model, value));
}

/** #1124 decides what a ticket may record. Any ticket number serves to ask it. */
function recordable(usage: DispatchUsage): boolean {
  try {
    advisoryUsageLine({ schema: 2, issue: 1, ...usage });
    return true;
  } catch (error) {
    if (error instanceof UsageFileError) return false;
    throw error;
  }
}

// Called at once. The executor turns its throw into a rejection, and a promise it returns is
// adopted, so neither failure reaches the advice, a retry or the deadline, nor a diagnostic.
function notify(observer: DispatchObserver, usage: DispatchUsage): void {
  void new Promise((resolve) => {
    resolve(observer(usage));
  }).catch(() => undefined);
}

/** The dispatches of one decision, in order. The provider comes from the checked policy. */
export function dispatches(
  provider: DispatchUsage["provider"],
  observer: DispatchObserver,
): Dispatches {
  let pending: Pick<DispatchUsage, "callId" | "at" | "provider"> | undefined;
  return {
    open() {
      pending = { callId: randomUUID(), at: new Date().toISOString(), provider };
    },
    close(reported) {
      if (!pending) return;
      const dispatch = pending;
      pending = undefined;
      const measured = reported && {
        ...dispatch,
        measurement: "measured" as const,
        model: reported.model,
        input: reported.input,
        output: reported.output,
      };
      notify(
        observer,
        measured && recordable(measured) ? measured : { ...dispatch, measurement: "unknown" },
      );
    },
  };
}
