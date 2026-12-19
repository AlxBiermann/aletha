import { describe, expect, it } from "vitest";
import {
  type DecisionAnswer,
  type DecisionQuestion,
  type DecisionRequest,
  type DecisionResult,
  decisionRequestSchema,
  parseDecisionResponse,
  parseDecisionUsage,
} from "./index.ts";

const noul: DecisionQuestion = { type: "noul", instructions: "Is the parcel late?" };
const choice: DecisionQuestion = {
  type: "choice",
  instructions: "How was it sent?",
  criteria: { ground: "By road", air: "By plane" },
};
const score: DecisionQuestion = {
  type: "score",
  instructions: "Rate the damage",
  criteria: ["None", "Dent", "Crushed"],
};
const request: DecisionRequest = {
  model: "local-alias",
  state: "The air shipment arrived on time with a dent.",
  questions: { late: noul, route: choice, damage: score },
};
const late: DecisionAnswer = { type: "noul", noul: 0.02 };
const route: DecisionAnswer = {
  type: "choice",
  choice: "air",
  confidence: 0.7,
  probabilities: { air: 0.9, ground: 0.1 },
};
const damage: DecisionAnswer = {
  type: "score",
  score: 1.25,
  confidence: 0.6,
  legend: { 0: "None", 1: "Dent", 2: "Crushed" },
  probabilities: { 0: 0, 1: 0.75, 2: 0.25 },
};
const usage = { input_tokens: 12345, output_tokens: 17 };
const answers = { damage, late, route };
const reply = { model: "actual-3", answers, usage };

function options(count: number) {
  return Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`option-${String(i)}`, "By road"] as const),
  );
}

function levels(count: number) {
  return Array.from({ length: count }, (_, i) => `level-${String(i)}`);
}

describe("accepts System One", () => {
  it("matches reordered answers to the parsed questions and keeps the model and billable count", () => {
    const parsed = decisionRequestSchema.parse(request);
    expect(parsed).toEqual(request);
    expect(parsed.questions.route).not.toBe(choice);
    const result: DecisionResult | undefined = parseDecisionResponse(parsed, reply);
    expect(result).toEqual({ model: "actual-3", answers, inputTokens: 12345 });
    expect(result?.answers.route).not.toBe(route);
    expect(result?.answers.damage).toMatchObject({ score: 1.25 });
    expect(result?.answers.route).toMatchObject({ choice: "air", probabilities: { air: 0.9 } });
    expect(result?.answers.late).toEqual({ type: "noul", noul: 0.02 });
  });

  it.each([
    [1, 1],
    [255, 10],
  ])("matches %i choices and %i ordered levels at the upper score", (choices, count) => {
    const criteria = options(choices);
    const ordered = levels(count);
    const questions = {
      route: { type: "choice", criteria },
      damage: { type: "score", criteria: ordered },
    };
    const parsed = decisionRequestSchema.parse({ ...request, questions });
    const probabilities = Object.fromEntries(
      Object.keys(criteria).map((key) => [key, key === "option-0" ? 1 : 0] as const),
    );
    const rating = {
      ...damage,
      score: count - 1,
      legend: Object.fromEntries(ordered.entries()),
      probabilities: Object.fromEntries(
        ordered.map((_, i) => [i, i === count - 1 ? 1 : 0] as const),
      ),
    };
    const batch = {
      damage: rating,
      route: { ...route, choice: "option-0", confidence: 1, probabilities },
    };
    expect(parseDecisionResponse(parsed, { ...reply, answers: batch })?.answers).toEqual(batch);
  });

  it("preserves text and optional yes/no descriptions, with zero usage and boundary probabilities", () => {
    const item = { ...noul, criteria: { true: "Late", false: "On time" } };
    const input = {
      ...request,
      state: "  text\n",
      questions: { first: item, second: { type: "noul" } },
    };
    const parsed = decisionRequestSchema.parse(input);
    expect(parsed).toEqual(input);
    const batch = { first: { ...late, noul: 0 }, second: { ...late, noul: 1 } };
    expect(
      parseDecisionResponse(parsed, {
        ...reply,
        answers: batch,
        usage: { input_tokens: 0, output_tokens: 0 },
      }),
    ).toEqual({ model: reply.model, answers: batch, inputTokens: 0 });
  });

  it.each(["__proto__", "constructor", "toString", "hasOwnProperty", " a.b "])(
    "keeps %j as an own question and option name",
    (name) => {
      const item = { type: "choice", criteria: { other: "By road", [name]: null } };
      const parsed = decisionRequestSchema.parse({
        ...request,
        questions: { [name]: item, late: noul },
      });
      expect(Object.hasOwn(parsed.questions, name)).toBe(true);
      expect(parsed.questions[name]).toEqual(item);
      const selected = { ...route, choice: name, probabilities: { [name]: 1, other: 0 } };
      const result = parseDecisionResponse(parsed, {
        ...reply,
        answers: { late, [name]: selected },
      });
      expect(result?.answers[name]).toEqual(selected);
      expect(result && Object.hasOwn(result.answers, name)).toBe(true);
    },
  );
});

describe("rejects System One request", () => {
  it.each([
    ["blank model", { model: " \t" }],
    ["missing model", { model: undefined }],
    ["object state", { state: { text: "hello" } }],
    ["array state", { state: ["hello"] }],
    ["missing state", { state: undefined }],
    ["empty questions", { questions: {} }],
    ["array of questions", { questions: [noul] }],
    ["empty name", { questions: { "": noul } }],
    ["blank name", { questions: { "  ": noul } }],
    ["invalid own name entry", { questions: { late: noul, ["__proto__"]: null } }],
    ["assets", { assets: { parcel: { type: "image" } } }],
    ["extra payload", { context: "anything" }],
    ["extra prototype key", { ["__proto__"]: "anything" }],
  ])("rejects %s", (_, edit) => {
    expect(decisionRequestSchema.safeParse({ ...request, ...edit }).success).toBe(false);
  });

  it.each([
    ["unknown type", { ...noul, type: "freeform" }],
    ["box", { ...noul, type: "box" }],
    ["extra question field", { ...choice, context: "text" }],
    ["non-text instructions", { ...noul, instructions: { image: "photo" } }],
    ["unknown Noul criterion", { ...noul, criteria: { maybe: "Sometimes" } }],
    ["non-text Noul criterion", { ...noul, criteria: { true: ["late"] } }],
    ["0 options", { ...choice, criteria: options(0) }],
    ["256 options", { ...choice, criteria: options(256) }],
    ["unnamed option", { ...choice, criteria: { " ": "By plane" } }],
    ["non-text option", { ...choice, criteria: { air: { image: "photo" } } }],
    ["ordered instead of named choices", { ...choice, criteria: ["air"] }],
    ["0 levels", { ...score, criteria: levels(0) }],
    ["11 levels", { ...score, criteria: levels(11) }],
    ["non-text level", { ...score, criteria: ["None", null] }],
    ["unordered levels", { ...score, criteria: { 0: "None" } }],
  ])("rejects %s alongside a valid question", (_, invalid) => {
    const input = { ...request, questions: { late: noul, invalid } };
    expect(decisionRequestSchema.safeParse(input).success).toBe(false);
  });
});

describe("rejects unmatched answers", () => {
  const parsed = decisionRequestSchema.parse(request);
  it.each([
    ["missing", { late, damage }],
    ["extra", { ...answers, stray: late }],
    ["extra own __proto__", { ...answers, ["__proto__"]: late }],
    ["renamed", { late, damage, path: route }],
    ["wrong type", { ...answers, route: late }],
    ["interchanged types", { ...answers, route: damage, damage: route }],
    ["inherited", { late, damage, __proto__: { route } }],
    ["hidden extra", Object.defineProperty({ ...answers }, "stray", { value: late })],
  ])("discards all answers when one is %s", (_, batch) => {
    expect(parseDecisionResponse(parsed, { ...reply, answers: batch })).toBeUndefined();
  });

  it.each(["__proto__", "constructor", "toString"])("requires an own answer for %j", (name) => {
    const asked = decisionRequestSchema.parse({
      ...request,
      questions: { late: noul, [name]: noul },
    });
    expect(parseDecisionResponse(asked, { ...reply, answers: { late } })).toBeUndefined();
    expect(
      parseDecisionResponse(asked, { ...reply, answers: { late, other: late } }),
    ).toBeUndefined();
  });
});

describe("rejects malformed answers", () => {
  const parsed = decisionRequestSchema.parse(request);
  it.each([
    ["null envelope", null],
    ["array envelope", [reply]],
    ["missing model", { answers, usage }],
    ["blank model", { ...reply, model: "\n" }],
    ["no answers", { ...reply, answers: {} }],
    ["no usage", { model: reply.model, answers }],
    ["missing input count", { ...reply, usage: { output_tokens: 0 } }],
    ["missing output count", { ...reply, usage: { input_tokens: 0 } }],
    ["negative input", { ...reply, usage: { ...usage, input_tokens: -1 } }],
    ["fractional output", { ...reply, usage: { ...usage, output_tokens: 0.5 } }],
    ["unsafe input count", { ...reply, usage: { ...usage, input_tokens: 2 ** 53 } }],
    ["string input count", { ...reply, usage: { ...usage, input_tokens: "12" } }],
    ["extra usage field", { ...reply, usage: { ...usage, other: 1 } }],
    ["generated text", { ...reply, text: "advice" }],
  ])("refuses %s", (_, invalid) => {
    expect(parseDecisionResponse(parsed, invalid)).toBeUndefined();
  });

  it.each([
    ["Noul NaN", { late: { ...late, noul: NaN } }],
    ["Noul above one", { late: { ...late, noul: 1.01 } }],
    ["Noul below zero", { late: { ...late, noul: -0.01 } }],
    ["extra generated text", { late: { ...late, text: "advice" } }],
    ["unoffered option", { route: { ...route, choice: "sea" } }],
    ["inherited option", { route: { ...route, choice: "constructor" } }],
    ["missing choice probability", { route: { ...route, probabilities: { air: 1 } } }],
    ["renamed choice probability", { route: { ...route, probabilities: { air: 0.9, road: 0.1 } } }],
    [
      "extra choice probability",
      { route: { ...route, probabilities: { ...route.probabilities, ["__proto__"]: 0 } } },
    ],
    [
      "invalid option probability",
      { route: { ...route, probabilities: { air: 1, ground: -0.1 } } },
    ],
    ["nonfinite choice confidence", { route: { ...route, confidence: Infinity } }],
    ["missing choice confidence", { route: { ...route, confidence: undefined } }],
    [
      "zero-based legend shifted",
      { damage: { ...damage, legend: { 1: "None", 2: "Dent", 3: "Crushed" } } },
    ],
    ["changed legend text", { damage: { ...damage, legend: { ...damage.legend, 1: "Crack" } } }],
    ["extra legend entry", { damage: { ...damage, legend: { ...damage.legend, 3: "Broken" } } }],
    ["missing score probability", { damage: { ...damage, probabilities: { 1: 0.75, 2: 0.25 } } }],
    [
      "renamed score probability",
      { damage: { ...damage, probabilities: { "00": 0, 1: 0.75, 2: 0.25 } } },
    ],
    [
      "extra score probability",
      { damage: { ...damage, probabilities: { ...damage.probabilities, 3: 0 } } },
    ],
    [
      "infinite score probability",
      { damage: { ...damage, probabilities: { ...damage.probabilities, 0: Infinity } } },
    ],
    ["high score confidence", { damage: { ...damage, confidence: 1.1 } }],
    ["negative score", { damage: { ...damage, score: -0.1 } }],
    ["score above last level", { damage: { ...damage, score: 2.01 } }],
    ["nonfinite score", { damage: { ...damage, score: NaN } }],
  ])("discards the batch on %s", (_, edit) => {
    expect(
      parseDecisionResponse(parsed, { ...reply, answers: { ...answers, ...edit } }),
    ).toBeUndefined();
  });
});

describe("projects reported usage", () => {
  const reported = { model: reply.model, input: 12345, output: 17 };

  it("keeps the answering model and both counts, whatever was asked", () => {
    expect(parseDecisionUsage(reply)).toStrictEqual(reported);
    const unoffered = { ...reply, answers: { ...answers, route: { ...route, choice: "sea" } } };
    expect(parseDecisionResponse(decisionRequestSchema.parse(request), unoffered)).toBeUndefined();
    expect(parseDecisionUsage(unoffered)).toStrictEqual(reported);
  });

  it("keeps two reported zeros as counts", () => {
    const zeros = { input_tokens: 0, output_tokens: 0 };
    expect(parseDecisionUsage({ ...reply, usage: zeros })).toStrictEqual({
      model: reply.model,
      input: 0,
      output: 0,
    });
  });

  it.each([
    ["null envelope", null],
    ["missing model", { answers, usage }],
    ["blank model", { ...reply, model: " " }],
    ["no usage", { model: reply.model, answers }],
    ["null usage", { ...reply, usage: null }],
    ["missing input count", { ...reply, usage: { output_tokens: 17 } }],
    ["missing output count", { ...reply, usage: { input_tokens: 12345 } }],
    ["negative output", { ...reply, usage: { ...usage, output_tokens: -1 } }],
    ["fractional input", { ...reply, usage: { ...usage, input_tokens: 0.5 } }],
    ["unsafe output count", { ...reply, usage: { ...usage, output_tokens: 2 ** 53 } }],
    ["string output count", { ...reply, usage: { ...usage, output_tokens: "17" } }],
    ["null input count", { ...reply, usage: { ...usage, input_tokens: null } }],
    ["extra usage field", { ...reply, usage: { ...usage, cache_read_tokens: 1 } }],
    ["inherited counts", { ...reply, usage: Object.create(usage) as unknown }],
    ["generated text", { ...reply, text: "advice" }],
    ["malformed answer", { ...reply, answers: { ...answers, late: { ...late, noul: 2 } } }],
    ["no answers", { ...reply, answers: {} }],
  ])("reports nothing for %s", (_, invalid) => {
    expect(parseDecisionUsage(invalid)).toBeUndefined();
  });
});
