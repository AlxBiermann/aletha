import { z } from "zod";

// Text-only subset of https://docs.typesafe.ai/api/system-one. No normalization: the
// names on the wire identify questions and options, including whitespace within a name.
const nonblank = z.string().regex(/\S/);
const text = z.string().nullable();
const instructions = text.optional();
const probability = z.number().min(0).max(1);
const tokens = z.int().nonnegative();

// A wire object has only its own JSON fields. Don't turn inherited values into advice
// or silently drop a hidden name when checking an exact set of keys.
const wireObject = z.custom<Record<string, unknown>>((value) => {
  if (typeof value !== "object" || value === null) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Reflect.ownKeys(value).every((key) => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return typeof key === "string" && field?.enumerable && "value" in field;
  });
});

// z.record silently skips __proto__. Parse every entry into a fresh dictionary where
// that name is ordinary data, just like constructor and toString.
function named<T>(item: z.ZodType<T>, max = Infinity) {
  return wireObject.transform((input, ctx) => {
    const names = Object.keys(input);
    if (names.length === 0 || names.length > max) {
      ctx.issues.push({ code: "custom", message: "invalid number of entries", input });
      return z.NEVER;
    }
    const result = Object.create(null) as Record<string, T>;
    for (const name of names) {
      const parsed = item.safeParse(input[name]);
      if (!/\S/.test(name) || !parsed.success) {
        ctx.issues.push({ code: "custom", message: "invalid entry", path: [name], input });
        return z.NEVER;
      }
      result[name] = parsed.data;
    }
    return result;
  });
}

const noulCriteria = wireObject.pipe(
  z.strictObject({ true: text.optional(), false: text.optional() }),
);
const question = wireObject.pipe(
  z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("noul"), instructions, criteria: noulCriteria.nullish() }),
    z.strictObject({ type: z.literal("choice"), instructions, criteria: named(text, 255) }),
    z.strictObject({
      type: z.literal("score"),
      instructions,
      criteria: z.array(z.string()).min(1).max(10),
    }),
  ]),
);
export type DecisionQuestion = z.infer<typeof question>;

/** Send only the parsed request, never the caller's original object. */
export const decisionRequestSchema = wireObject.pipe(
  z.strictObject({ model: nonblank, state: z.string(), questions: named(question) }),
);
export type DecisionRequest = z.infer<typeof decisionRequestSchema>;

const probabilities = named(probability);
const answer = wireObject.pipe(
  z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("noul"), noul: probability }),
    z.strictObject({
      type: z.literal("choice"),
      choice: nonblank,
      confidence: probability,
      probabilities,
    }),
    z.strictObject({
      type: z.literal("score"),
      score: z.number().nonnegative(),
      confidence: probability,
      legend: named(z.string()),
      probabilities,
    }),
  ]),
);
export type DecisionAnswer = z.infer<typeof answer>;

const reply = wireObject.pipe(
  z.strictObject({
    model: nonblank,
    answers: named(answer),
    usage: wireObject.pipe(z.strictObject({ input_tokens: tokens, output_tokens: tokens })),
  }),
);
const response = reply.transform(({ model, answers, usage }) => ({
  model,
  answers,
  inputTokens: usage.input_tokens,
}));
export type DecisionResult = z.infer<typeof response>;

const reported = reply.transform(({ model, usage }) => ({
  model,
  input: usage.input_tokens,
  output: usage.output_tokens,
}));
/** The answering model and both reported counts of one reply. Never an answer. */
export type DecisionUsage = z.infer<typeof reported>;

/**
 * What a reply reports about itself under the same strict wire contract as advice, whether
 * or not its answers match a request. The model is still the peer's free text.
 */
export function parseDecisionUsage(input: unknown): DecisionUsage | undefined {
  return reported.safeParse(input).data;
}

// For a score's ordered criteria the array's own enumerable keys are exactly "0" … "n-1".
function sameNames(expected: object, actual: object): boolean {
  const names = Object.keys(expected);
  return (
    names.length === Object.keys(actual).length && names.every((key) => Object.hasOwn(actual, key))
  );
}

function matches(asked: DecisionQuestion, reply: DecisionAnswer): boolean {
  switch (asked.type) {
    case "noul":
      return reply.type === "noul";
    case "choice":
      return (
        reply.type === "choice" &&
        Object.hasOwn(asked.criteria, reply.choice) &&
        sameNames(asked.criteria, reply.probabilities)
      );
    case "score":
      return (
        reply.type === "score" &&
        reply.score <= asked.criteria.length - 1 &&
        sameNames(asked.criteria, reply.probabilities) &&
        sameNames(asked.criteria, reply.legend) &&
        asked.criteria.every((level, index) => reply.legend[index] === level)
      );
  }
}

/** Match a reply to the validated request. A single bad answer discards the batch. */
export function parseDecisionResponse(
  request: DecisionRequest,
  input: unknown,
): DecisionResult | undefined {
  const parsed = response.safeParse(input);
  if (!parsed.success) return undefined;
  const { answers } = parsed.data;
  if (!sameNames(request.questions, answers)) return undefined;
  for (const [name, asked] of Object.entries(request.questions)) {
    const reply = answers[name];
    if (!reply || !matches(asked, reply)) return undefined;
  }
  return parsed.data;
}

/** Both cutoffs belong to the uncertain interval. */
export function readNoul(p: number, noBelow = 0.3, yesAbove = 0.7): "no" | "unsure" | "yes" {
  if (p < noBelow) return "no";
  if (p > yesAbove) return "yes";
  return "unsure";
}

/** Choice always selects an option, even when none fits. Ask the companion first. */
export function readChoice(
  answer: Extract<DecisionAnswer, { type: "choice" }>,
  anyFits: Extract<DecisionAnswer, { type: "noul" }>,
  minProbability = 0.7,
): string | null {
  if (readNoul(anyFits.noul) !== "yes") return null;
  const selected = answer.probabilities[answer.choice];
  return selected !== undefined && selected >= minProbability ? answer.choice : null;
}
