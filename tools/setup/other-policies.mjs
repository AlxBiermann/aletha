// The other Actions policies of the repository that tools/setup/github.mjs reports (#660): GitHub
// applies every policy that matches a workflow, so another active one over a workflow the expected
// policy targets can block what the expected one allows (docs/architecture/code-owner-enforcement.md).
import { UNSUPPORTED_GLOB, firstMatch } from "../lib/glob.mjs";

function strings(list) {
  return Array.isArray(list) ? list.filter((item) => typeof item === "string") : [];
}

/**
 * Whether an active policy takes in the workflow `path`; no condition or no include takes in all.
 * `firstMatch` lets `**` cross `.github`; it ignores case for the includes and keeps it for the
 * excludes, and an include it cannot read counts as a match: each choice fails closed.
 */
function appliesTo(policy, path) {
  if (policy.enforcement !== "active") return false;
  const condition = policy.conditions?.workflow_path;
  const include = strings(condition?.include);
  const unreadable = include.some((glob) => glob === "~ALL" || UNSUPPORTED_GLOB.test(glob));
  const included = include.length === 0 || unreadable || firstMatch(path, include) !== null;
  return (
    included && firstMatch(path, strings(condition?.exclude), { caseSensitive: true }) === null
  );
}

/** Whether every rule of `policy` only restricts events and allows each of `events`. */
function allowsEvents(policy, events) {
  const rules = Array.isArray(policy.rules) ? policy.rules : [];
  return rules.every(
    (rule) =>
      rule?.type === "restrict_action_events" &&
      events.every((event) => strings(rule.parameters?.allowed_events).includes(event)),
  );
}

/**
 * One line per other active policy and expected workflow it takes in, unless it only restricts
 * events and allows every event the expected policy allows. `--apply` leaves these policies be.
 */
export function otherPolicyDiffs(expected, others) {
  const paths = expected.conditions.workflow_path.include;
  const events = expected.rules.flatMap((rule) => rule.parameters.allowed_events ?? []);
  return others
    .filter((policy) => !allowsEvents(policy, events))
    .flatMap((policy) =>
      paths
        .filter((path) => appliesTo(policy, path))
        .map(
          (path) =>
            `actions_policy: policy ${JSON.stringify(policy.name)} (id ${policy.id}) also applies to ${path}; GitHub applies both, so it may block what this one allows: change or delete it by hand`,
        ),
    );
}
