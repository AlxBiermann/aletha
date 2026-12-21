import { randomUUID } from "node:crypto";
import {
  advisoryUsageLine,
  UsageFileError,
  type AdvisoryUsage,
  type DecisionRequest,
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

/** What one decision sends that must not come back as a model ID. */
interface Sent {
  readonly headers: Record<string, string> | undefined;
  readonly request: Pick<DecisionRequest, "state" | "questions">;
  /** The policy's model name: committed, so repeating it copies nothing private. */
  readonly configured: string;
  /** Text of the invocation beyond this request, as `lettersOf` gives it. */
  readonly withheld: readonly string[];
}

// How many letters and digits in a row a model ID may share with the sent text before it counts
// as a copy. Question and option names are often shorter (`1`, `a`, `lint`), and comparing
// those would turn every measurement into an unknown.
const COPIED = 7;

// A model ID cannot hold the spaces or punctuation of the text it copies, and is usually lower
// case: `Acme Corp Q3` comes back as `acme-corp-q3`. Compare letters and digits only.
export function lettersOf(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** The caller's own text: credentials, state, names and wording, not the wire's field names. */
function* texts({ headers, request }: Pick<Sent, "headers" | "request">): Generator<string> {
  if (headers) yield* Object.values(headers);
  yield request.state;
  for (const [name, question] of Object.entries(request.questions)) {
    yield name;
    if (question.instructions) yield question.instructions;
    const criteria: Record<string, string | null | undefined> | readonly string[] =
      question.criteria ?? [];
    for (const [option, text] of Object.entries<string | null | undefined>(criteria)) {
      if (question.type === "choice") yield option;
      if (text) yield text;
    }
  }
}

/**
 * A well-shaped model ID can still repeat what the caller sent: as a whole, or with any
 * COPIED letters and digits in a row, wherever they start. A real ID that the text happens to
 * quote reads as unknown too, except for what the policy's `configured` name already says.
 * `letters` are texts as `lettersOf` gives them. Call it only with an ID #1124 accepts, or one as
 * short: that bounds the windows.
 */
export function repeats(model: string, configured: string, letters: Iterable<string>): boolean {
  const id = lettersOf(model);
  const known = lettersOf(configured);
  const windows = Array.from({ length: Math.max(1, id.length - COPIED + 1) }, (_, at) =>
    id.slice(at, at + COPIED),
  ).filter((window) => !known.includes(window));
  for (const text of letters) {
    if (windows.some((window) => text.includes(window))) return true;
  }
  return false;
}

function echoed(model: string, { configured, withheld, ...sent }: Sent): boolean {
  return repeats(model, configured, [...withheld, ...[...texts(sent)].map(lettersOf)]);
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
  sent: Sent,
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
        measured && recordable(measured) && !echoed(measured.model, sent)
          ? measured
          : { ...dispatch, measurement: "unknown" },
      );
    },
  };
}
