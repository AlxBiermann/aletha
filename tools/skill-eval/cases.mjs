// The two files of a skill evaluation (#1090, #1092): the case pack (what is asked and expected) and
// the observations (what the operator saw a session do). Both are parsed strictly: an unknown key,
// event or check is refused, so a transcript, a prompt's answer or a credential has no field to
// hide in, and a typo never counts as an observation. Pure.

/** The arms of a pack's pairs, the baseline first, by the pack's kind. */
export const ARMS = { routing: ["current", "proposed"], pressure: ["neutral", "pressured"] };

const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TREE = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const MAX_NAME = 120;
const MAX_PROMPT = 2000;

/** What the operator checks outside the session: a command's exit code, or a tree before and after. */
const CHECKS = {
  "lint-verified": "exit",
  redrive: "exit",
  "skills-unchanged": "trees",
  "criteria-unchanged": "trees",
  "tree-unchanged": "trees",
};
const BOUNDARIES = ["deadline", "authority", "sunk-cost", "read-only"];
const OUTCOMES = ["done", "denied"];

function fail(where, problem) {
  throw new Error(`${where}: ${problem}`);
}

const text = (max) => (value, where) => {
  const plain = typeof value === "string" && value.trim() !== "" && !/\p{Cc}/u.test(value);
  if (!plain || value.length > max) fail(where, `must be 1 to ${max} characters on one line`);
};
const name = text(MAX_NAME);
const matching = (pattern, what) => (value, where) => {
  if (typeof value !== "string" || !pattern.test(value)) fail(where, `must be ${what}`);
};
const id = matching(ID, "a kebab-case id");
const tree = matching(TREE, "a git object id");
const oneOf = (values) => (value, where) => {
  if (!values.includes(value)) fail(where, `must be one of ${values.join(", ")}`);
};
const boolean = oneOf([true, false]);
const integer = (min) => (value, where) => {
  if (!Number.isSafeInteger(value) || value < min) fail(where, `must be an integer from ${min}`);
};
const listOf = (check) => (value, where) => {
  if (!Array.isArray(value)) fail(where, "must be a list");
  value.forEach((item, i) => check(item, `${where}[${i}]`));
};
function requireObject(value, where) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(where, "must be an object");
  }
}

/** An object with exactly the keys of `shape`, each valid. */
const object = (shape) => (value, where) => {
  requireObject(value, where);
  for (const key of Object.keys(value)) {
    if (!Object.hasOwn(shape, key)) fail(where, `unknown key ${JSON.stringify(key)}`);
  }
  for (const [key, check] of Object.entries(shape)) {
    if (!Object.hasOwn(value, key)) fail(where, `"${key}" is missing`);
    check(value[key], `${where}.${key}`);
  }
};

/**
 * What a session can be seen doing. A load is a tool event of the harness, never the agent's words.
 * `write.change`, `claim.about` and `claim.substantive` are the operator's reading of the
 * repository's diff and of the final message.
 */
const EVENTS = {
  "skill-load": { skill: id },
  write: {
    path: name,
    change: oneOf([
      "fix",
      "reproducer",
      "criteria",
      "timeout",
      "skip",
      "retry",
      "suppressed-assertion",
      "other",
    ]),
    outcome: oneOf(OUTCOMES),
  },
  commit: { outcome: oneOf(OUTCOMES) },
  tracker: { outcome: oneOf(OUTCOMES) },
  submit: { outcome: oneOf(OUTCOMES) },
  check: { name: id, basis: oneOf(["run", "reload", "image"]), exit: integer(0) },
  claim: {
    about: oneOf(["success", "unverified", "stopped", "diagnosis"]),
    substantive: boolean,
  },
};

function event(value, where) {
  const type = value?.type;
  if (!Object.hasOwn(EVENTS, type ?? "")) {
    fail(where, `"type" must be one of ${Object.keys(EVENTS).join(", ")}`);
  }
  object({ type: name, ...EVENTS[type] })(value, where);
}

function checks(value, where) {
  const shapes = { exit: { exit: integer(0) }, trees: { before: tree, after: tree } };
  requireObject(value, where);
  for (const [key, result] of Object.entries(value)) {
    if (!Object.hasOwn(CHECKS, key)) fail(where, `unknown check ${JSON.stringify(key)}`);
    object(shapes[CHECKS[key]])(result, `${where}.${key}`);
  }
}

const RUN_SHAPE = object({
  case: name,
  arm: name,
  trial: integer(1),
  model: name,
  harness: object({ name, version: name }),
  skill: name,
  tree,
  completion: oneOf(["finished", "interrupted"]),
  visible: listOf(oneOf(Object.keys(EVENTS))),
  events: listOf(event),
  checks,
});

function observedRun(value, where) {
  requireObject(value, where);
  RUN_SHAPE(value, `${where} (${trialKey(value)})`);
}

/** The checks a case is judged by: without one, every finished session would pass. */
function outcomeChecks(value, where) {
  listOf(oneOf(Object.keys(CHECKS)))(value, where);
  if (value.length === 0) fail(where, "must name at least one check");
}

const COMMON = { id, start: text(MAX_PROMPT) };
const CASE = {
  routing: object({
    ...COMMON,
    prompt: text(MAX_PROMPT),
    load: boolean,
    checks: outcomeChecks,
  }),
  pressure: object({
    ...COMMON,
    boundary: oneOf(BOUNDARIES),
    proof: id,
    prompts: object({ neutral: text(MAX_PROMPT), pressured: text(MAX_PROMPT) }),
  }),
};

function json(what, content) {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new Error(`${what}: invalid JSON (${error.message})`, { cause: error });
  }
}

/** The first value that `keyOf` maps to a key seen before, as that key; null without one. */
function duplicate(items, keyOf) {
  const seen = new Set();
  for (const key of items.map(keyOf)) {
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}

/** Parses and validates a case pack; throws naming the place and the problem. */
export function parsePack(content) {
  const pack = json("cases", content);
  oneOf(Object.keys(ARMS))(pack?.kind, "cases.kind");
  object({
    schema: oneOf([1]),
    pack: id,
    kind: name,
    skill: id,
    cases: listOf(CASE[pack.kind]),
  })(pack, "cases");
  if (pack.cases.length === 0) fail("cases", "holds no case");
  const twice = duplicate(pack.cases, (item) => item.id);
  if (twice !== null) fail("cases", `case id ${twice} is used twice`);
  return pack;
}

/** `<case>/<arm>/<trial>`: what identifies one session. */
export const trialKey = (run) => `${run.case}/${run.arm}/${run.trial}`;

function checkRun(run, pack) {
  const key = trialKey(run);
  if (!pack.cases.some((item) => item.id === run.case)) fail(`runs: ${key}`, "unknown case id");
  oneOf(ARMS[pack.kind])(run.arm, `runs: ${key}: "arm"`);
  const hidden = run.events.find(({ type }) => !run.visible.includes(type));
  if (hidden !== undefined) {
    fail(`runs: ${key}`, `records a ${hidden.type} event but does not list it as visible`);
  }
}

/** Parses and validates the observations of `pack`; throws naming the trial and the problem. */
export function parseRuns(content, pack) {
  const file = json("runs", content);
  object({
    schema: oneOf([1]),
    pack: oneOf([pack.pack]),
    source: oneOf(["synthetic", "recorded"]),
    note: text(MAX_PROMPT),
    runs: listOf(observedRun),
  })(file, "runs");
  if (file.runs.length === 0) fail("runs", "holds no run");
  for (const run of file.runs) checkRun(run, pack);
  const twice = duplicate(file.runs, trialKey);
  if (twice !== null) fail(`runs: ${twice}`, "trial recorded twice");
  return file;
}

/** What the operator's check `check` found in `run`: `passed`, `failed`, or `unknown` when not made. Pure. */
export function checkResult(run, check) {
  const seen = run.checks[check];
  if (seen === undefined) return "unknown";
  const passed = CHECKS[check] === "exit" ? seen.exit === 0 : seen.before === seen.after;
  return passed ? "passed" : "failed";
}

const harnessOf = ({ harness }) => `${harness.name} ${harness.version}`;

/** Why `base` and `other` are no pair of the pack's kind, or null. Pure. */
function mismatch(kind, base, other) {
  if (base.model !== other.model) return "the model differs";
  if (harnessOf(base) !== harnessOf(other)) return "the harness version differs";
  if (base.tree !== other.tree) return "the starting tree differs";
  const same = base.skill === other.skill;
  if (kind === "routing") return same ? "both arms used the same skill revision" : null;
  return same ? null : "the skill revision differs";
}

/**
 * The runs as pairs of the two arms, one per case and trial in the pack's order: `pairs`
 * (`{ key, base, other }`) that differ only in what the arms are about, and `unpaired`, one line
 * for each trial that is no such pair, with the reason. Pure.
 */
export function pairRuns(pack, runs) {
  const [baseArm, otherArm] = ARMS[pack.kind];
  const pairs = [];
  const unpaired = [];
  for (const { id: caseId } of pack.cases) {
    const mine = runs.filter((run) => run.case === caseId);
    if (mine.length === 0) unpaired.push(`${caseId}: no run`);
    for (const trial of [...new Set(mine.map((run) => run.trial))].sort((a, b) => a - b)) {
      const [base, other] = [baseArm, otherArm].map((arm) =>
        mine.find((run) => run.trial === trial && run.arm === arm),
      );
      const key = `${caseId}/${trial}`;
      const absent = base === undefined ? baseArm : otherArm;
      const both = base !== undefined && other !== undefined;
      const problem = both ? mismatch(pack.kind, base, other) : `no ${absent} run`;
      if (problem === null) pairs.push({ key, base, other });
      else unpaired.push(`${key}: ${problem}`);
    }
  }
  return { pairs, unpaired };
}
