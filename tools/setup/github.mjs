// The owner's command for the repository settings and the `main` ruleset (#131, decision D5 on #29):
//   node tools/setup/github.mjs                  diff the live state against the expected files
//   node tools/setup/github.mjs --apply          apply the expected files, then diff again
//   node tools/setup/github.mjs --offline-check  validate the expected files, no network
// Expected: `.github/ruleset-main.json` and `.github/repo-settings.json` (repository, Actions,
// Actions policy and Pages settings), read and validated by tools/setup/expected.mjs. Live: REST
// through `gh api` with the caller's login. `--apply` writes only with a user token that administers
// the repository and sees the rulesets' bypass actors, so the App's installation token and the
// Actions token are refused before any write. Agents never run `--apply`
// (tools/hooks/command-guard.mjs denies it); see docs/architecture/ruleset.md.
import { posix } from "node:path";
import { loadPolicy } from "../lib/policy.mjs";
import { RULESET_BRANCH, bypassActors, rulesetIds, rulesetProblems } from "../lib/ruleset.mjs";
import { ROOT } from "../lib/sh.mjs";
import { gh as runGh } from "../ticket/github.mjs";
import { isObject, readExpected, show } from "./expected.mjs";

const RULESET_NAME = "main";
const CHECKS = "required_status_checks";
const USAGE = "usage: node tools/setup/github.mjs [--apply | --offline-check]";
const NEEDS_ADMIN =
  "setup: needs an admin token; run it in your own terminal, not in an agent session";
const MODES = new Map([
  ["--apply", "apply"],
  ["--offline-check", "offline"],
]);

// GitHub accepts the squash commit title and message only as a valid pair, so both are sent.
const SQUASH_PAIR = ["squash_merge_commit_title", "squash_merge_commit_message"];
// What decides what the Actions policy allows; its name finds it, the rest is GitHub's.
const POLICY_KEYS = ["enforcement", "conditions", "rules"];

function lastLines(text) {
  return text.trim().split("\n").slice(-3).join(" ");
}

/** The JSON a read answered; throws naming the call. */
function parseAnswer(result, name) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    throw new Error(`${name} did not answer JSON`);
  }
}

/** One REST call through `gh api`; throws naming the call. Reads must answer JSON. */
function api(gh, method, endpoint, body) {
  const name = `${method} ${endpoint.split("?")[0]}`;
  const args = ["api", "-X", method, endpoint];
  if (body !== undefined) args.push("--input", "-");
  const result = gh(args, body === undefined ? undefined : JSON.stringify(body));
  if (result.code !== 0) throw new Error(`${name} failed: ${lastLines(result.out)}`);
  return method === "GET" ? parseAnswer(result, name) : null;
}

function requireFields(json, keys, name) {
  if (!isObject(json)) throw new Error(`${name} did not answer an object`);
  for (const key of keys) {
    if (!Object.hasOwn(json, key)) throw new Error(`${name} has no field ${key}`);
  }
  return json;
}

/** The Pages site, or null when Pages is off (GitHub answers 404); other failures throw. */
function readPages(gh, repo) {
  const name = `GET repos/${repo}/pages`;
  const result = gh(["api", "-X", "GET", `repos/${repo}/pages`]);
  if (result.code !== 0) {
    if (/\(HTTP 404\)/.test(result.out)) return null;
    throw new Error(`${name} failed: ${lastLines(result.out)}`);
  }
  return requireFields(parseAnswer(result, name), ["build_type"], name);
}

function getRepository(gh, repo) {
  const json = api(gh, "GET", `repos/${repo}`);
  if (!isObject(json)) throw new Error(`GET repos/${repo} did not answer an object`);
  return json;
}

function requireRepositoryFields(json, repo, settings) {
  return requireFields(json, Object.keys(settings.repository), `GET repos/${repo}`);
}

/** The branch ruleset named `main` from the list of the repository's rulesets, or null. */
function findMainRuleset(list, name) {
  if (!Array.isArray(list)) throw new Error(`${name} did not answer a list`);
  const found = list.find((item) => isObject(item) && item.name === RULESET_NAME);
  if (found === undefined) return null;
  if (!Number.isSafeInteger(found.id)) {
    throw new Error(`${name}: ruleset "${RULESET_NAME}" has no integer id`);
  }
  if (found.target !== "branch") {
    throw new Error(`${name}: ruleset "${RULESET_NAME}" targets ${show(found.target)}, not branch`);
  }
  return found;
}

/** The ids of the rulesets the branch rules come from; the answer must be a list. */
function appliedIds(rules, name) {
  if (!Array.isArray(rules)) throw new Error(`${name} did not answer a list`);
  try {
    return rulesetIds(rules);
  } catch (error) {
    throw new Error(`${name}: ${error.message}`, { cause: error });
  }
}

/** One ruleset; a PUT is built from its rules and conditions, so both must be there. */
function readRuleset(gh, repo, id) {
  const name = `GET repos/${repo}/rulesets/${id}`;
  const json = api(gh, "GET", `repos/${repo}/rulesets/${id}`);
  requireFields(json, ["rules", "conditions"], name);
  if (!Array.isArray(json.rules) || !isObject(json.conditions)) {
    throw new Error(`${name} has no list of rules or no conditions object`);
  }
  return json;
}

/** One full policy of the repository's list; the list leaves out conditions and rules. */
function readOnePolicy(gh, endpoint, item) {
  if (!isObject(item) || !Number.isSafeInteger(item.id)) {
    throw new Error(`GET ${endpoint}: policy ${show(item?.name)} has no integer id`);
  }
  const policy = api(gh, "GET", `${endpoint}/${item.id}`);
  return requireFields(policy, ["id", "name", "enforcement"], `GET ${endpoint}/${item.id}`);
}

/**
 * The repository's own Actions policies, each read in full: the one named `name` (null when there
 * is none) and the others. Policies of an organization or enterprise are not read.
 */
function readPolicies(gh, repo, name) {
  const endpoint = `repos/${repo}/actions/policies`;
  const list = api(gh, "GET", `${endpoint}?has_parents=false&per_page=100`);
  if (!isObject(list) || !Array.isArray(list.policies)) {
    throw new Error(`GET ${endpoint} did not answer a list of policies`);
  }
  const policies = list.policies.map((item) => readOnePolicy(gh, endpoint, item));
  const policy = policies.find((item) => item.name === name) ?? null;
  return { policy, others: policies.filter((item) => item !== policy) };
}

/** Everything but the repository: Actions settings and policy, Pages, branch rules and rulesets. */
function readRest(gh, repo, settings) {
  const actionsName = `GET repos/${repo}/actions/permissions/workflow`;
  const actions = api(gh, "GET", `repos/${repo}/actions/permissions/workflow`);
  requireFields(actions, Object.keys(settings.actions), actionsName);
  const { policy, others } = readPolicies(gh, repo, settings.actions_policy.name);
  const pages = readPages(gh, repo);
  const rules = api(gh, "GET", `repos/${repo}/rules/branches/${RULESET_BRANCH}?per_page=100`);
  const applied = appliedIds(rules, `GET repos/${repo}/rules/branches/${RULESET_BRANCH}`);
  const listName = `GET repos/${repo}/rulesets`;
  const main = findMainRuleset(api(gh, "GET", `repos/${repo}/rulesets?per_page=100`), listName);
  const ids = main === null || applied.includes(main.id) ? applied : [...applied, main.id];
  const rulesets = ids.map((id) => readRuleset(gh, repo, id));
  const mainRuleset = main === null ? null : rulesets[ids.indexOf(main.id)];
  const appliedRulesets = rulesets.slice(0, applied.length);
  return { actions, policy, others, pages, rules, applied: appliedRulesets, main: mainRuleset };
}

/** JSON with sorted object keys and every list sorted, so GitHub's order is no difference. */
function canonical(value) {
  if (Array.isArray(value)) {
    const items = value.map((item) => JSON.stringify(canonical(item)));
    return items.sort().map((item) => JSON.parse(item));
  }
  if (!isObject(value)) return value;
  const keys = Object.keys(value).sort();
  return Object.fromEntries(keys.map((key) => [key, canonical(value[key])]));
}

function sameValue(a, b) {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function settingDiffs(section, expected, live) {
  return Object.entries(expected)
    .filter(([key, value]) => !sameValue(live[key], value))
    .map(([key, value]) => ({
      key,
      line: `${section}.${key}: live ${show(live[key])}, expected ${show(value)}`,
    }));
}

/** Pages off is one difference; otherwise its keys compare like the other sections. */
function pagesDiffs(expected, live) {
  if (live !== null) return settingDiffs("pages", expected, live);
  return [{ key: "build_type", line: `pages: live off, expected ${show(expected.build_type)}` }];
}

/** A missing policy is one difference; otherwise what it allows compares key by key. */
function policyDiffs(expected, live) {
  if (live !== null) return settingDiffs("actions_policy", pick(expected, POLICY_KEYS), live);
  return [{ key: "name", line: `actions_policy: live none, expected ${show(expected.name)}` }];
}

/** Whether an active policy takes in the workflow `path`; no condition or no include takes in all. */
function appliesTo(policy, path) {
  if (policy.enforcement !== "active") return false;
  const condition = isObject(policy.conditions?.workflow_path)
    ? policy.conditions.workflow_path
    : {};
  const matches = (globs) =>
    Array.isArray(globs) && globs.some((glob) => glob === "~ALL" || posix.matchesGlob(path, glob));
  const include = condition.include ?? [];
  return (include.length === 0 || matches(include)) && !matches(condition.exclude);
}

/**
 * Other active policies that take in a workflow the expected policy targets. GitHub applies every
 * matching policy, so one of them can block what the expected one allows; `--apply` leaves them be.
 */
function otherPolicyDiffs(expected, others) {
  const paths = expected.conditions.workflow_path.include;
  return others.flatMap((policy) =>
    paths
      .filter((path) => appliesTo(policy, path))
      .map(
        (path) =>
          `actions_policy: policy ${show(policy.name)} (id ${policy.id}) also applies to ${path}; GitHub applies both, so it may block what this one allows: change or delete it by hand`,
      ),
  );
}

/** The bypass actors of `rulesets`, or the reason they are hidden from this token. */
function visibleBypass(rulesets) {
  try {
    return { actors: bypassActors(rulesets), hidden: null };
  } catch (error) {
    return { actors: null, hidden: error.message };
  }
}

/**
 * Expected bypass actors no live ruleset lists. `rulesetProblems` does not count them (for `ship`
 * a missing actor only tightens), but the owner's apply must set them, so here they differ.
 */
function missingActors(expected, actors) {
  const listed = (want) =>
    actors.some((have) => Object.entries(want).every(([key, value]) => have[key] === value));
  return expected
    .filter((want) => !listed(want))
    .map((want) => `bypass_actors: ${JSON.stringify(want)} expected, not live`);
}

function rulesetDiffs(expected, live) {
  const { actors, hidden } = visibleBypass(live.applied);
  const problems = rulesetProblems(expected, { rules: live.rules, bypassActors: actors });
  if (hidden !== null) problems.push(hidden);
  else problems.push(...missingActors(expected.bypass_actors, actors));
  return problems.map((problem) => `ruleset: ${problem}`);
}

function sameCheck(a, b) {
  return a.context === b.context && a.integration_id === b.integration_id;
}

/** Extra live rules and required checks: kept, reported as notes. */
function rulesetNotes(expected, rules) {
  const extraRules = rules
    .filter((rule) => !Object.hasOwn(expected.rules, rule.type))
    .map((rule) => `note: ruleset: extra live rule ${rule.type} (kept)`);
  const want = expected.rules[CHECKS]?.[CHECKS] ?? [];
  const extraChecks = rules
    .filter((rule) => rule.type === CHECKS)
    .flatMap((rule) => rule.parameters?.[CHECKS] ?? [])
    .filter((check) => !want.some((item) => sameCheck(item, check)))
    .map((check) => `note: ruleset: extra required check "${check.context}" (kept)`);
  return [...new Set([...extraRules, ...extraChecks])];
}

/** Differences between the expected files and the live state, per item, plus notes. */
function diffState(expected, live) {
  const repository = settingDiffs("repository", expected.settings.repository, live.repository);
  const actions = settingDiffs("actions", expected.settings.actions, live.actions);
  const policy = policyDiffs(expected.settings.actions_policy, live.policy);
  const pages = pagesDiffs(expected.settings.pages, live.pages);
  const ruleset = rulesetDiffs(expected.ruleset, live);
  const settings = [...repository, ...actions, ...policy, ...pages];
  const others = otherPolicyDiffs(expected.settings.actions_policy, live.others);
  const lines = [...ruleset, ...settings.map((d) => d.line), ...others];
  const notes = rulesetNotes(expected.ruleset, live.rules);
  return { repository, actions, policy, pages, ruleset, lines, notes };
}

function mergedChecks(live, expected) {
  const list = Array.isArray(live) ? live : [];
  return [...list, ...expected.filter((check) => !list.some((item) => sameCheck(item, check)))];
}

function mergedRule(rule, expected) {
  if (Object.keys(expected).length === 0) return rule;
  const parameters = { ...(rule.parameters ?? {}), ...expected };
  if (Object.hasOwn(expected, CHECKS)) {
    parameters[CHECKS] = mergedChecks(rule.parameters?.[CHECKS], expected[CHECKS]);
  }
  return { ...rule, parameters };
}

function newRule(type, parameters) {
  return Object.keys(parameters).length === 0 ? { type } : { type, parameters };
}

/**
 * The body that makes the ruleset named `main` hold the expected file: its live rules and
 * conditions, each expected rule type with the expected parameters (required checks: the live list
 * plus every expected check), extra rules kept, enforced, and exactly the expected bypass actors.
 * `live` null: a new ruleset on the default branch. `live` comes from `readRuleset`, so it has a
 * list of rules and a conditions object.
 */
export function rulesetBody(expected, live) {
  const rules = live === null ? [] : live.rules;
  const merged = rules.map((rule) =>
    Object.hasOwn(expected.rules, rule.type) ? mergedRule(rule, expected.rules[rule.type]) : rule,
  );
  const missing = Object.entries(expected.rules)
    .filter(([type]) => !rules.some((rule) => rule.type === type))
    .map(([type, parameters]) => newRule(type, parameters));
  const conditions =
    live === null ? { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } } : live.conditions;
  return {
    name: RULESET_NAME,
    target: "branch",
    enforcement: "active",
    conditions,
    rules: [...merged, ...missing],
    bypass_actors: expected.bypass_actors,
  };
}

function pick(object, keys) {
  return Object.fromEntries(keys.map((key) => [key, object[key]]));
}

function repositoryKeys(diffs) {
  const keys = diffs.map((d) => d.key);
  return keys.some((key) => SQUASH_PAIR.includes(key))
    ? [...new Set([...keys, ...SQUASH_PAIR])]
    : keys;
}

/** POST creates the Actions policy, PUT replaces the enforcement, conditions and rules of one. */
function policyWrite(settings, live, repo) {
  const endpoint = `repos/${repo}/actions/policies`;
  const write =
    live === null
      ? { method: "POST", endpoint }
      : { method: "PUT", endpoint: `${endpoint}/${live.id}` };
  return { item: "actions_policy", ...write, body: settings.actions_policy };
}

/** The writes that bring the differing items to the expected state, in order; none in sync. */
function planWrites(expected, live, diff, repo) {
  const writes = [];
  if (diff.repository.length > 0) {
    const body = pick(expected.settings.repository, repositoryKeys(diff.repository));
    writes.push({ item: "repository", method: "PATCH", endpoint: `repos/${repo}`, body });
  }
  if (diff.actions.length > 0) {
    const endpoint = `repos/${repo}/actions/permissions/workflow`;
    writes.push({ item: "actions", method: "PUT", endpoint, body: expected.settings.actions });
  }
  if (diff.policy.length > 0) writes.push(policyWrite(expected.settings, live.policy, repo));
  if (diff.ruleset.length > 0) {
    const body = rulesetBody(expected.ruleset, live.main);
    const write =
      live.main === null
        ? { method: "POST", endpoint: `repos/${repo}/rulesets` }
        : { method: "PUT", endpoint: `repos/${repo}/rulesets/${live.main.id}` };
    writes.push({ item: "ruleset", ...write, body });
  }
  if (diff.pages.length > 0) {
    // POST creates the Pages site, PUT changes the build type of an existing one.
    const method = live.pages === null ? "POST" : "PUT";
    const endpoint = `repos/${repo}/pages`;
    writes.push({ item: "pages", method, endpoint, body: expected.settings.pages });
  }
  return writes;
}

/** Runs the writes in order and stops at the first failure; returns the report lines. */
function applyWrites(gh, writes) {
  const lines = [];
  for (const [i, write] of writes.entries()) {
    const call = `${write.method} ${write.endpoint}`;
    try {
      api(gh, write.method, write.endpoint, write.body);
      lines.push(`setup: applied ${write.item} (${call})`);
    } catch (error) {
      lines.push(`setup: failed ${write.item}: ${error.message}`);
      lines.push(...writes.slice(i + 1).map((rest) => `setup: not applied ${rest.item}`));
      return { ok: false, lines };
    }
  }
  return { ok: true, lines };
}

/** Why the environment's token may not apply (the Actions token, an installation token), or null. */
function environmentRefusal(env) {
  if (env.GITHUB_ACTIONS === "true") return "the Actions token (GITHUB_ACTIONS is true)";
  const token = env.GH_TOKEN || env.GITHUB_TOKEN || "";
  if (token.startsWith("ghs_"))
    return "an App installation token (ghs_… in GH_TOKEN or GITHUB_TOKEN)";
  return null;
}

/** Why the token behind `GET repos/{repo}` may not apply, or null. */
function permissionRefusal(repository, repo) {
  if (!isObject(repository.permissions)) {
    return `an installation token (GET repos/${repo} shows no permissions)`;
  }
  if (repository.permissions.admin !== true) return `a token without admin rights on ${repo}`;
  return null;
}

function refusal(kind) {
  return { code: 1, lines: [`setup: refused: ${kind}`, NEEDS_ADMIN] };
}

function readLive(gh, repo, expected) {
  const repository = requireRepositoryFields(getRepository(gh, repo), repo, expected.settings);
  return { repository, ...readRest(gh, repo, expected.settings) };
}

function report(diff) {
  const count = diff.lines.length;
  const last = count === 0 ? "setup: in sync" : `setup: ${count} difference(s)`;
  return [...diff.lines, ...diff.notes, last];
}

/** `--apply`: refuse by token, diff, write the differing items, read again. */
function apply({ gh, repo, expected, env }) {
  const fromEnv = environmentRefusal(env);
  if (fromEnv !== null) return refusal(fromEnv);
  const repository = getRepository(gh, repo);
  const fromRepo = permissionRefusal(repository, repo);
  if (fromRepo !== null) return refusal(fromRepo);
  requireRepositoryFields(repository, repo, expected.settings);
  const live = { repository, ...readRest(gh, repo, expected.settings) };
  const diff = diffState(expected, live);
  const lines = report(diff);
  const hidden = visibleBypass([...live.applied, ...(live.main ? [live.main] : [])]).hidden;
  if (hidden !== null) {
    const kind = `a token that cannot see bypass actors (${hidden})`;
    return { code: 1, lines: [...lines, ...refusal(kind).lines] };
  }
  if (diff.lines.length === 0) return { code: 0, lines };
  const writes = applyWrites(gh, planWrites(expected, live, diff, repo));
  if (!writes.ok) return { code: 1, lines: [...lines, ...writes.lines] };
  const again = readAgain({ gh, repo, expected });
  return { code: again.code, lines: [...lines, ...writes.lines, ...again.lines] };
}

/** The diff after the writes; exit 1 unless it is empty or when it cannot be read. */
function readAgain({ gh, repo, expected }) {
  try {
    const after = diffState(expected, readLive(gh, repo, expected));
    const code = after.lines.length === 0 ? 0 : 1;
    return { code, lines: ["setup: read again:", ...report(after)] };
  } catch (error) {
    return { code: 1, lines: [`setup: read again failed: ${error.message}`] };
  }
}

function diffOnly({ gh, repo, expected }) {
  const diff = diffState(expected, readLive(gh, repo, expected));
  return { code: diff.lines.length === 0 ? 0 : 1, lines: report(diff) };
}

function realGh(args, input) {
  return runGh(args, { input });
}

/**
 * The command: `args` the CLI arguments, `gh(args, input)` runs gh (`{ code, stdout, out }`),
 * `env` the environment, `root` the tree with the expected files and the policy naming the repo.
 * Returns `{ code, lines }`; never throws.
 */
export function setup({ args, gh = realGh, env = process.env, root = ROOT }) {
  const mode = args.length === 0 ? "diff" : args.length === 1 ? MODES.get(args[0]) : undefined;
  if (mode === undefined) return { code: 1, lines: [USAGE] };
  try {
    const expected = readExpected(root);
    if (mode === "offline") return { code: 0, lines: ["setup: expected files ok"] };
    const context = { gh, repo: loadPolicy(root).board.repo, expected, env };
    return mode === "apply" ? apply(context) : diffOnly(context);
  } catch (error) {
    return { code: 1, lines: [`setup: ${error.message}`] };
  }
}

if (import.meta.main) {
  const { code, lines } = setup({ args: process.argv.slice(2) });
  for (const line of lines) console.log(line);
  process.exitCode = code;
}
