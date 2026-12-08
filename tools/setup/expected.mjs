// The expected files of tools/setup/github.mjs and their validation: `.github/ruleset-main.json`
// (parsed by tools/lib/ruleset.mjs) and `.github/repo-settings.json` (repository, Actions, fork pull
// request approval, Actions policy and Pages settings).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { EXPECTED_RULESET_FILE, expectedRulesetFromText } from "../lib/ruleset.mjs";
import { ROOT } from "../lib/sh.mjs";

export const SETTINGS_FILE = ".github/repo-settings.json";

// The settings file: every key required, no other key allowed. A string names a JSON type, an
// array lists the allowed values.
const SETTINGS_SHAPE = {
  schema: [1],
  repository: {
    allow_auto_merge: "boolean",
    allow_squash_merge: "boolean",
    allow_merge_commit: "boolean",
    allow_rebase_merge: "boolean",
    delete_branch_on_merge: "boolean",
    squash_merge_commit_title: ["PR_TITLE", "COMMIT_OR_PR_TITLE"],
    squash_merge_commit_message: ["PR_BODY", "COMMIT_MESSAGES", "BLANK"],
  },
  actions: {
    default_workflow_permissions: ["read", "write"],
    can_approve_pull_request_reviews: "boolean",
  },
  // Which fork pull requests wait for a maintainer's approval before their workflows run (#737), in
  // the values of https://docs.github.com/en/rest/actions/permissions ("Set fork PR contributor
  // approval permissions for a repository"): the repository is public, so every external
  // contributor's waits.
  fork_pr_approval: {
    approval_policy: [
      "first_time_contributors_new_to_github",
      "first_time_contributors",
      "all_external_contributors",
    ],
  },
  // The repository Actions policy found by its name (#660), in the body shape of
  // https://docs.github.com/en/rest/actions/policies: since the repository is public, GitHub's
  // default policy blocks `pull_request_target`, which `protected-paths` needs.
  actions_policy: {
    name: "string",
    enforcement: ["active", "disabled", "evaluate"],
    conditions: { workflow_path: { include: "array", exclude: "array" } },
    rules: "array",
  },
  // The website in docs/site/ is deployed by .github/workflows/pages.yml, so Pages builds from a
  // workflow, not from a branch.
  pages: {
    build_type: ["workflow"],
  },
};

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function isObject(value) {
  return typeOf(value) === "object";
}

function requireSetting(ok, path, problem) {
  if (!ok) throw new Error(`${SETTINGS_FILE}: "${path}" ${problem}`);
}

function keyPath(path, key) {
  return path === "" ? key : `${path}.${key}`;
}

function checkSetting(spec, value, path) {
  if (Array.isArray(spec)) {
    const allowed = spec.map((item) => JSON.stringify(item)).join(", ");
    requireSetting(spec.includes(value), path, `must be one of ${allowed}, got ${show(value)}`);
  } else if (typeof spec === "string") {
    requireSetting(typeOf(value) === spec, path, `must be a ${spec}, got ${typeOf(value)}`);
  } else {
    requireSetting(isObject(value), path || "(root)", `must be an object, got ${typeOf(value)}`);
    for (const key of Object.keys(value)) {
      requireSetting(Object.hasOwn(spec, key), keyPath(path, key), "is not a known key");
    }
    for (const [key, inner] of Object.entries(spec)) {
      requireSetting(Object.hasOwn(value, key), keyPath(path, key), "is missing");
      checkSetting(inner, value[key], keyPath(path, key));
    }
  }
}

// The values GitHub accepts in an Actions policy's rules
// (https://docs.github.com/en/rest/actions/policies, "Create a repository Actions policy").
const EVENTS = [
  "branch_protection_rule",
  "check_run",
  "check_suite",
  "create",
  "delete",
  "deployment",
  "deployment_status",
  "discussion",
  "discussion_comment",
  "fork",
  "gollum",
  "image_version",
  "issue_comment",
  "issues",
  "label",
  "merge_group",
  "milestone",
  "page_build",
  "project",
  "project_card",
  "project_column",
  "public",
  "pull_request",
  "pull_request_review",
  "pull_request_review_comment",
  "pull_request_target",
  "push",
  "registry_package",
  "release",
  "repository_dispatch",
  "schedule",
  "status",
  "watch",
  "workflow_call",
  "workflow_dispatch",
  "workflow_run",
];
const ACTOR_TYPES = [
  "User",
  "Bot",
  "Team",
  "BusinessTeam",
  "EnterpriseTeam",
  "IntegrationInstallation",
  "App",
  "RepositoryRole",
];

function isActor(actor) {
  const keys = isObject(actor) ? Object.keys(actor) : ["?"];
  const known = keys.every((key) => key === "id" || key === "type");
  return known && Number.isSafeInteger(actor.id) && ACTOR_TYPES.includes(actor.type);
}

// Each rule type: the one list its parameters hold, and what an item of that list must be.
const POLICY_RULES = {
  restrict_action_events: {
    list: "allowed_events",
    item: (event) => EVENTS.includes(event),
    what: "one of GitHub's event names",
  },
  restrict_actions_actors: {
    list: "allowed_actors",
    item: isActor,
    what: `an object of an integer id and a type of ${ACTOR_TYPES.join(", ")}`,
  },
};

function isPathList(value) {
  return value.every((item) => typeof item === "string" && item !== "");
}

/** One rule: a known type, no other key, and parameters holding exactly its non-empty list. */
function checkRule(rule, at) {
  const typed = isObject(rule) && typeof rule.type === "string";
  const known = typed && Object.hasOwn(POLICY_RULES, rule.type);
  const types = Object.keys(POLICY_RULES).join(", ");
  requireSetting(known, at, `must be an object whose type is one of ${types}`);
  const extra = Object.keys(rule).find((key) => key !== "type" && key !== "parameters");
  requireSetting(extra === undefined, keyPath(at, extra), "is not a known key");
  const { list, item, what } = POLICY_RULES[rule.type];
  const parameters = rule.parameters;
  const only = isObject(parameters) && Object.keys(parameters).join() === list;
  requireSetting(
    only && Array.isArray(parameters[list]),
    `${at}.parameters`,
    `must hold only the list ${list}`,
  );
  const values = parameters[list];
  requireSetting(values.length > 0, `${at}.parameters.${list}`, "must not be empty");
  for (const [index, value] of values.entries()) {
    requireSetting(
      item(value),
      `${at}.parameters.${list}.${index}`,
      `must be ${what}, got ${show(value)}`,
    );
  }
}

/** What the shape cannot say: at least one workflow path, and only known rules. */
function checkPolicy({ conditions, rules }) {
  const where = "actions_policy.conditions.workflow_path";
  const { include, exclude } = conditions.workflow_path;
  const atLeastOne = include.length > 0 && isPathList(include);
  requireSetting(
    atLeastOne,
    `${where}.include`,
    "must list at least one workflow path, none empty",
  );
  requireSetting(
    isPathList(exclude),
    `${where}.exclude`,
    "must list only workflow paths, none empty",
  );
  requireSetting(rules.length > 0, "actions_policy.rules", "must list at least one rule");
  for (const [index, rule] of rules.entries()) checkRule(rule, `actions_policy.rules.${index}`);
}

/** Validates the expected settings; throws naming the key path. */
export function parseRepoSettings(json) {
  checkSetting(SETTINGS_SHAPE, json, "");
  checkPolicy(json.actions_policy);
  return json;
}

export function show(value) {
  return value === undefined ? "none" : JSON.stringify(value);
}

/** Both expected files from the tree at `root`; throws naming the file and the key path. */
export function readExpected(root = ROOT) {
  const ruleset = expectedRulesetFromText(readFileSync(join(root, EXPECTED_RULESET_FILE), "utf8"));
  const text = readFileSync(join(root, SETTINGS_FILE), "utf8");
  let json;
  try {
    json = JSON.parse(text);
  } catch (error) {
    throw new Error(`${SETTINGS_FILE} is not JSON: ${error.message}`, { cause: error });
  }
  return { ruleset, settings: parseRepoSettings(json) };
}
