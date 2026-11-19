// The expected ruleset of the default branch (.github/ruleset-main.json) and its comparison with the
// live rules. Pure: the scheduled job `ruleset-drift` (tools/ci/ruleset-drift.mjs) and
// `tools/ticket.mjs ship` fetch the live JSON and pass it in.
//
// Expected file: { "schema": 1, "branch": "main", "bypass_actors": [<actor>…],
//                  "rules": { "<rule type>": { "<parameter>": <value>, … }, … } }
// Live rules: the response of GET /repos/{owner}/{repo}/rules/branches/main.

export const EXPECTED_RULESET_FILE = ".github/ruleset-main.json";

/**
 * The branch the file describes. The drift workflow fetches `rules/branches/main` and `ship`
 * merges into `main`, so the file may name no other branch.
 */
export const RULESET_BRANCH = "main";

// The rule whose check list is compared per check instead of as a whole.
const CHECKS_RULE = "required_status_checks";

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function isObject(value) {
  return typeOf(value) === "object";
}

function fail(path, problem) {
  throw new Error(`${EXPECTED_RULESET_FILE}: "${path}" ${problem}`);
}

function requireThat(ok, path, problem) {
  if (!ok) fail(path, problem);
}

function validateChecks(checks, path) {
  requireThat(Array.isArray(checks) && checks.length > 0, path, "must be a non-empty array");
  checks.forEach((check, i) => {
    const at = `${path}[${i}]`;
    requireThat(isObject(check), at, "must be an object");
    requireThat(typeof check.context === "string" && check.context !== "", at, "needs a context");
    requireThat(Number.isSafeInteger(check.integration_id), at, "needs an integer integration_id");
  });
}

/** Validates the expected file's shape and returns it; throws naming the key path. */
export function parseExpectedRuleset(json) {
  requireThat(isObject(json), "(root)", `must be an object, got ${typeOf(json)}`);
  requireThat(json.schema === 1, "schema", `must be 1, got ${JSON.stringify(json.schema)}`);
  const branch = JSON.stringify(json.branch);
  requireThat(
    json.branch === RULESET_BRANCH,
    "branch",
    `must be "${RULESET_BRANCH}", got ${branch}`,
  );
  requireThat(Array.isArray(json.bypass_actors), "bypass_actors", "must be an array");
  const rules = json.rules;
  const keyed = isObject(rules) && Object.keys(rules).length > 0;
  requireThat(keyed, "rules", "must be a non-empty object keyed by rule type");
  for (const [type, parameters] of Object.entries(rules)) {
    requireThat(isObject(parameters), `rules.${type}`, "must be an object ({} for no parameters)");
  }
  if (rules[CHECKS_RULE] !== undefined) {
    const path = `rules.${CHECKS_RULE}.${CHECKS_RULE}`;
    validateChecks(rules[CHECKS_RULE][CHECKS_RULE], path);
  }
  return json;
}

/** The expected file from its text; `source` names it in errors. */
export function expectedRulesetFromText(text, source = EXPECTED_RULESET_FILE) {
  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`${source} is not JSON: ${error.message}`, { cause: error });
  }
  return parseExpectedRuleset(json);
}

/** Text of a JSON value with object keys sorted, so equal values give equal text. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (isObject(value)) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function show(value) {
  return value === undefined ? "none" : canonical(value);
}

/** Arrays compare as sets (order and repeats ignored); every other value by its canonical text. */
function sameValue(expected, live) {
  if (!Array.isArray(expected) || !Array.isArray(live)) return canonical(expected) === show(live);
  const want = new Set(expected.map(canonical));
  const have = new Set(live.map(canonical));
  return want.size === have.size && [...want].every((item) => have.has(item));
}

/** Each expected check needs a live check with its context and its integration_id. */
function checkListProblems(prefix, expected, live) {
  if (!Array.isArray(live)) return [`${prefix}: expected a list of checks, got ${show(live)}`];
  const problems = [];
  for (const check of expected) {
    const named = live.filter((item) => isObject(item) && item.context === check.context);
    if (named.length === 0) {
      problems.push(`${prefix}: "${check.context}" missing`);
    } else if (!named.some((item) => item.integration_id === check.integration_id)) {
      const got = named.map((item) => show(item.integration_id)).join(", ");
      problems.push(
        `${prefix}: "${check.context}" integration_id expected ${check.integration_id}, got ${got}`,
      );
    }
  }
  return problems;
}

/** Differences between the expected parameters of rule `type` and one live rule of that type. */
function parameterProblems(type, expected, rule) {
  // Rules without parameters (deletion, …) omit the key or return null.
  const live = rule.parameters ?? {};
  if (!isObject(live)) return [`${type}: parameters expected an object, got ${show(live)}`];
  const problems = [];
  for (const [key, value] of Object.entries(expected)) {
    const prefix = `${type}.${key}`;
    if (type === CHECKS_RULE && key === CHECKS_RULE) {
      problems.push(...checkListProblems(prefix, value, live[key]));
    } else if (!sameValue(value, live[key])) {
      problems.push(`${prefix}: expected ${show(value)}, got ${show(live[key])}`);
    }
  }
  return problems;
}

/**
 * Problems of one expected rule. Several rulesets can each add a rule of one type, and the
 * strictest applies: one live rule that matches every expected parameter is enough. Otherwise the
 * problems of the closest one.
 */
function ruleProblems(type, expected, rules) {
  const candidates = rules.filter((rule) => rule.type === type);
  if (candidates.length === 0) return [`${type}: missing`];
  let closest = null;
  for (const rule of candidates) {
    const problems = parameterProblems(type, expected, rule);
    if (problems.length === 0) return [];
    if (closest === null || problems.length < closest.length) closest = problems;
  }
  return closest;
}

/** Fail closed: a response that is not a list of typed rules is a problem, never silence. */
function shapeProblems(rules) {
  if (!Array.isArray(rules)) {
    return [`live rules: expected a JSON array of rules, got ${typeOf(rules)}`];
  }
  const problems = [];
  rules.forEach((rule, i) => {
    if (!isObject(rule) || typeof rule.type !== "string") {
      problems.push(`live rules: entry ${i} has no string "type"`);
    }
  });
  return problems;
}

function bypassProblems(expected, actors) {
  const allowed = new Set(expected.map(canonical));
  return actors
    .filter((actor) => !allowed.has(canonical(actor)))
    .map((actor) => `bypass_actors: ${canonical(actor)} not expected`);
}

/**
 * Named differences between the expected ruleset and the live one; empty when the live rules hold
 * everything expected. `live`: `{ rules, bypassActors }`, `rules` the rules/branches response,
 * `bypassActors` an array (from `bypassActors`) or null when the caller's token cannot see them
 * (then they are not compared). A live actor the file does not list is a problem; an expected
 * actor missing live, extra live rules and extra required checks only tighten: no problem
 * (`tools/setup/github.mjs` still applies a missing expected actor).
 */
export function rulesetProblems(expected, live) {
  const shape = shapeProblems(live.rules);
  if (shape.length > 0) return shape;
  const problems = [];
  for (const [type, parameters] of Object.entries(expected.rules)) {
    problems.push(...ruleProblems(type, parameters, live.rules));
  }
  const actors = live.bypassActors ?? null;
  if (actors !== null) problems.push(...bypassProblems(expected.bypass_actors, actors));
  return problems;
}

/** Ids of the rulesets the live rules come from, first seen first; throws on an entry without. */
export function rulesetIds(rules) {
  if (!Array.isArray(rules)) return [];
  const ids = [];
  rules.forEach((rule, i) => {
    const id = isObject(rule) ? rule.ruleset_id : undefined;
    if (!Number.isSafeInteger(id)) throw new Error(`live rule ${i} has no integer ruleset_id`);
    if (!ids.includes(id)) ids.push(id);
  });
  return ids;
}

/**
 * The bypass actors of every ruleset response (GET /repos/{owner}/{repo}/rulesets/{id}). GitHub
 * returns `bypass_actors` only to a caller with write access to the ruleset: a response without it
 * throws, so a token that cannot see them never passes for one that found none.
 */
export function bypassActors(rulesets) {
  const actors = [];
  for (const ruleset of rulesets) {
    if (!isObject(ruleset) || !Array.isArray(ruleset.bypass_actors)) {
      const id = isObject(ruleset) ? ruleset.id : undefined;
      throw new Error(
        `ruleset ${id ?? "?"} shows no bypass_actors; only a token with write access to the ruleset sees them`,
      );
    }
    actors.push(...ruleset.bypass_actors);
  }
  return actors;
}
