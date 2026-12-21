// How a `correct` command that asks the optional decision model names what it acted on: one
// record per answer, with the model that answered (docs/architecture/correction-loop.md, "Class
// advice"). The answering ID is a reply's only free text, so it is shown only as a plain model ID.
import { readNoul } from "@aletha/core";
import type { DecisionRequest, DecisionResult } from "@aletha/core";

/** One answer a command acted on. */
export interface DecisionTrace {
  readonly question: string;
  readonly value: string;
  /** The answering model as `modelLabel` shows it, never the configured alias. */
  readonly model: string;
}

/** A plain model ID: a dot only before version digits, so no host, path or credential. */
const MODEL_ID = /^[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+|\.[0-9]+)*$/;

/** `model` when it is a plain ID and `echoes` finds nothing sent in it, else `[redacted]`. */
export function modelLabel(model: string, echoes: (model: string) => boolean): string {
  return model.length <= 128 && MODEL_ID.test(model) && !echoes(model) ? model : "[redacted]";
}

/** One trace per question of `asked`, in its order; `selected` is what its choices came to. */
export function decisionTraces(
  asked: Pick<DecisionRequest, "questions">,
  { answers }: DecisionResult,
  model: string,
  selected = "",
): DecisionTrace[] {
  return Object.keys(asked.questions).map((question) => {
    const answer = answers[question];
    const value = answer?.type === "noul" ? readNoul(answer.noul) : selected;
    return { question, value, model };
  });
}

/** The one line a trace takes on stderr. */
export function traceLine({ question, value, model }: DecisionTrace): string {
  return `decision: ${question} = ${value} (model: ${model})`;
}
