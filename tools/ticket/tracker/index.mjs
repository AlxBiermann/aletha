// The tracker of the ticket tools (#127): where a ticket's Status, Priority and Size live.
// `tracker.adapter` in `.aletha/policy.json` names the adapter (default `github-labels`); this
// registry is the only place that knows the adapters, and nothing outside this folder imports one.
// A further adapter is a file here, an entry in `ADAPTERS`, and its name in both policy validators.
//
// Every adapter has `name`, `repo`, `where` (how messages name it: "the project board"),
// `settleMs` (how long `new` waits before re-reading a status it set) and these operations:
// - `fields()`: `{ Status, Priority, Size }`, the names of each in board order;
// - `option(field, name)`: a value to write; an unknown name refuses with the existing names;
// - `rank(field, name)`: position in board order, unset or unknown last;
// - `items()`: the tracked issues of `board.repo` as
//   `{ ref, number, title, state, status, priority, size }` (`ref`: the adapter's handle);
// - `item(number)`: `{ ref, status }`, or null when the tracker does not hold the issue;
// - `add(issue)`: holds the issue `{ number, url }`; returns its `ref`;
// - `set(ref, option)`: writes one field;
// - `ensureStatus(number, url, option)`: re-reads the status and writes it only when it differs;
//   may return a line for the caller to print (`github-labels`: GitHub closed the issue first,
//   #268), else null or nothing;
// - `addCommand(issue)`: the command a human runs to put the issue on the tracker by hand.
import { Refusal } from "../github.mjs";
import { GithubLabels, NAME as LABELS } from "./github-labels.mjs";
import { GithubProject, NAME as PROJECT } from "./github-project.mjs";

const DEFAULT_ADAPTER = LABELS;
const ADAPTERS = new Map([
  [LABELS, GithubLabels],
  [PROJECT, GithubProject],
]);

/** The product's own task store (local mode); the ticket tools work only on GitHub. */
const LOCAL = "local";

/** The adapter name `policy` selects. */
export function adapterName(policy) {
  return policy.tracker?.adapter ?? DEFAULT_ADAPTER;
}

/**
 * Refuses a policy whose tracker is `local`, before anything reads its `board` (a local policy
 * may have none): `tools/ticket.mjs` keeps tickets on GitHub.
 */
export function refuseLocalTracker(policy) {
  if (adapterName(policy) !== LOCAL) return;
  throw new Refusal(
    `tracker.adapter "${LOCAL}" is the product's task store (aletha task); tools/ticket.mjs needs ${[...ADAPTERS.keys()].join(" or ")}`,
    `set tracker.adapter in .aletha/policy.json to ${[...ADAPTERS.keys()].join(" or ")}, or use aletha task`,
  );
}

/** The tracker `policy` selects (`name`: another adapter than the policy's, for the migration). */
export function trackerFor(policy, name = adapterName(policy)) {
  refuseLocalTracker({ tracker: { adapter: name } });
  const Adapter = ADAPTERS.get(name);
  if (Adapter === undefined) {
    throw new Refusal(
      `tracker.adapter "${name}" is not known; known: ${[...ADAPTERS.keys()].join(", ")}`,
      "fix .aletha/policy.json (node packages/cli/src/bin.ts policy check names the key)",
    );
  }
  return new Adapter(policy);
}
