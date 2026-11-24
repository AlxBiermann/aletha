// A ticket's proof criteria as `start`, `coverage` and `ship` read them: live from the issue body,
// frozen from `.trellis/evidence/<N>/criteria.json`.
import { criteriaPath, readCriteria, textHash } from "../lib/evidence-bundle.mjs";
import { ROOT } from "../lib/sh.mjs";
import { normaliseCriteria } from "./criteria.mjs";
import { Refusal } from "./github.mjs";

export function today() {
  return new Date().toISOString().slice(0, 10);
}

/** The issue's normalised proof criteria and their hash; refuses when the section is missing. */
export function liveCriteria(n, body) {
  try {
    const text = normaliseCriteria(body);
    return { text, hash: textHash(text) };
  } catch (error) {
    throw new Refusal(
      `#${n}: ${error.message}`,
      `add "- [ ] **P1** <behavior>" lines under "## Proof criteria" with gh issue edit ${n}`,
    );
  }
}

/** The validated `criteria.json` of #n under `root` (null: none); refuses when it is invalid. */
export function frozenCriteria(n, root = ROOT) {
  const { criteria, errors } = readCriteria(root, n);
  if (errors.length) {
    const file = criteriaPath(n);
    throw new Refusal(
      `the frozen proof criteria of #${n} are invalid:\n${errors.map((e) => `  ${e}`).join("\n")}`,
      `restore ${file} from git history (git log -p -- ${file}); record a change of the criteria with ship --criteria-changed "<reason>", never by editing the file`,
    );
  }
  return criteria;
}
