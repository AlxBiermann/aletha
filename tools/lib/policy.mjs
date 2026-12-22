import { readFileSync } from "node:fs";
import { join } from "node:path";
import { UNSUPPORTED_GLOB } from "./glob.mjs";
import { ROOT } from "./sh.mjs";

export const POLICY_FILE = ".aletha/policy.json";

// Mirrors `parsePolicy` in `packages/core/src/policy.ts` constraint for constraint; the shared
// cases under `fixtures/policy/cases/` pin both (`tools/lib/policy.test.mjs`,
// `packages/cli/src/policy/policy-cases.test.ts`).

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function fail(path, problem) {
  throw new Error(`${POLICY_FILE}: "${path || "(root)"}" ${problem}`);
}

/** A leaf check: `test(value)` decides, `expected` describes a passing value. */
function leaf(expected, test) {
  return (value, path) => {
    if (!test(value)) fail(path, `must be ${expected}, got ${JSON.stringify(value)}`);
  };
}

function oneOf(...values) {
  return leaf(`one of ${values.map((v) => JSON.stringify(v)).join(", ")}`, (value) =>
    values.includes(value),
  );
}

const nonEmptyString = leaf(
  "a non-empty string",
  (value) => typeof value === "string" && value !== "",
);
const positiveInteger = leaf(
  "a positive integer",
  (value) => Number.isSafeInteger(value) && value > 0,
);

/** A real calendar date in `YYYY-MM-DD` form. */
const isoDate = leaf("a valid YYYY-MM-DD date", (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
});

function globPattern(value, path) {
  nonEmptyString(value, path);
  const char = UNSUPPORTED_GLOB.exec(value)?.[0];
  if (char !== undefined) {
    fail(
      path,
      `uses unsupported glob syntax "${char}" in "${value}"; only *, ? and ** are supported`,
    );
  }
}

/** A non-empty array of supported globs (`protectedPaths`, `agentPaths`). */
function patternList(value, path) {
  if (!Array.isArray(value)) fail(path, `must be an array of strings, got ${typeOf(value)}`);
  if (value.length === 0) fail(path, "must list at least one pattern");
  value.forEach((item, i) => globPattern(item, `${path}.${i}`));
}

const githubLogin = leaf(
  "a GitHub login (1 to 39 letters, digits or inner single hyphens)",
  (value) =>
    typeof value === "string" && /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/.test(value),
);

/**
 * The optional code-owner model, both keys or neither: `codeOwner` (the GitHub login that owns
 * every path needing a human) and `agentPaths` (the allowlist an agent may change alone).
 */
function codeOwnerModel(policy) {
  const hasOwner = Object.hasOwn(policy, "codeOwner");
  const hasPaths = Object.hasOwn(policy, "agentPaths");
  if (hasOwner) githubLogin(policy.codeOwner, "codeOwner");
  if (hasPaths) patternList(policy.agentPaths, "agentPaths");
  if (hasOwner && !hasPaths) fail("agentPaths", "is missing (required with codeOwner)");
  if (hasPaths && !hasOwner) fail("codeOwner", "is missing (required with agentPaths)");
}

/** The optional agent identity (#125): `identity.agent` is "shared" (the ambient login) or "app". */
function identityModel(policy) {
  if (Object.hasOwn(policy, "identity")) {
    checkShape(policy.identity, { agent: oneOf("shared", "app") }, "identity");
  }
}

/**
 * The tracker adapters (#127); an absent `tracker` means the first one. `local` is the product's
 * own task store (local mode, `docs/architecture/local-mode.md`); the ticket tools refuse it.
 */
const TRACKER_ADAPTERS = ["github-labels", "github-project", "local"];

/** `board`, when present: `repo` always, `owner` and `number` (the Project) when present. */
const BOARD = {
  repo: leaf(
    "<owner>/<repo>",
    (value) => typeof value === "string" && /^[^/\s]+\/[^/\s]+$/.test(value),
  ),
};

/**
 * The optional tracker (#127): `tracker.adapter` is one of `TRACKER_ADAPTERS`. `board` is required
 * unless the tracker is `local`; `board.owner` and `board.number` (the Project) are checked when
 * present and required with `github-project`.
 */
function trackerModel(policy) {
  if (Object.hasOwn(policy, "tracker")) {
    checkShape(policy.tracker, { adapter: oneOf(...TRACKER_ADAPTERS) }, "tracker");
  }
  if (!Object.hasOwn(policy, "board")) {
    if (policy.tracker?.adapter === "local") return;
    fail("board", 'is missing (required unless tracker.adapter is "local")');
  }
  checkShape(policy.board, BOARD, "board");
  const project = policy.tracker?.adapter === "github-project";
  for (const [key, check] of [
    ["owner", nonEmptyString],
    ["number", positiveInteger],
  ]) {
    if (Object.hasOwn(policy.board, key)) check(policy.board[key], `board.${key}`);
    else if (project)
      fail(`board.${key}`, 'is missing (required with tracker.adapter "github-project")');
  }
}

/**
 * The optional `base`: the ref a task branch starts from and is measured against (local mode), a
 * full ref name without whitespace, `..`, `~`, `^`, `:`, `?`, `*`, `[` or a backslash.
 */
const fullRef = leaf(
  "a full ref name (refs/…) without whitespace, .., ~, ^, :, ?, *, [ or \\",
  (value) => typeof value === "string" && /^refs\/(?!.*\.\.)[^\s~^:?*[\\]+$/.test(value),
);

function baseModel(policy) {
  if (Object.hasOwn(policy, "base")) fullRef(policy.base, "base");
}

/**
 * The optional `usage` (#256, #635): where `aletha hook stop` records the token usage of ticket
 * sessions, "commit" (with the evidence, the default) or "local" (only on this machine).
 */
function usageModel(policy) {
  if (Object.hasOwn(policy, "usage")) oneOf("commit", "local")(policy.usage, "usage");
}

// Unlike leaf(), these checks must never echo a supplied value, even on a type error.
const DECISION_MODEL = {
  provider(value, path) {
    if (value !== "typesafe" && value !== "local") fail(path, 'must be "typesafe" or "local"');
  },
  model(value, path) {
    if (typeof value !== "string" || !/[^\s\u0085]/.test(value)) {
      fail(path, "must be a non-blank model name");
    }
  },
};

const LOCAL_DECISION_MODEL = {
  ...DECISION_MODEL,
  baseUrl(value, path) {
    // Match the literal authority before URL parsing can normalize e.g. 127.1 or %6cocalhost.
    const raw =
      typeof value === "string" &&
      /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(?::\d+)?\/?$/.exec(value);
    const url = raw && URL.parse(value);
    if (!url || url.hostname !== raw[1] || url.port === "0") {
      fail(path, "must be an HTTP(S) origin on 127.0.0.1, localhost or [::1]");
    }
  },
};

// Unknown keys come from the policy. Keep the dotted path on one line, as in parsePolicy.
function printableKey(key) {
  return key.replace(
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu,
    (char) => `\\u{${char.codePointAt(0).toString(16)}}`,
  );
}

function decisionModel(policy) {
  const config = policy.decisionModel;
  if (config === undefined) return;
  const local = config?.provider === "local";
  const shape = local ? LOCAL_DECISION_MODEL : DECISION_MODEL;
  checkShape(config, shape, "decisionModel");
  if (!local && /^jev-(latest|preview)$/i.test(config.model.replace(/[\s\u0085]/g, ""))) {
    fail("decisionModel.model", "must pin a model version instead of a moving alias");
  }
  for (const key of Object.keys(config)) {
    if (!Object.hasOwn(shape, key)) fail(`decisionModel.${printableKey(key)}`, "is unknown");
  }
}

/** PRD "Override": an override expires after 14 days at the latest. */
const MAX_OVERRIDE_DAYS = 14;
const DAY_MS = 86_400_000;

/** An override's `rule`: free text, or `level:<n>` for the maturity level it puts in force (#1209). */
function overrideRule(value, path) {
  nonEmptyString(value, path);
  if (value.startsWith("level:") && !/^level:[0-4]$/.test(value)) {
    fail(path, `must be level:<n> with a level from 0 to 4, got ${JSON.stringify(value)}`);
  }
}

/** One dated override of a rule: what, who, when, until when, why, and where it is written. */
const OVERRIDE_ENTRY = {
  rule: overrideRule,
  grantedBy: nonEmptyString,
  grantedAt: isoDate,
  until: isoDate,
  reason: nonEmptyString,
  see: nonEmptyString,
};

/** The optional `overrides` (#356): an array of entries, each ending 1 to 14 days after it began. */
function overridesModel(policy) {
  if (!Object.hasOwn(policy, "overrides")) return;
  const { overrides } = policy;
  if (!Array.isArray(overrides)) fail("overrides", `must be an array, got ${typeOf(overrides)}`);
  overrides.forEach((entry, i) => {
    const path = `overrides.${i}`;
    checkShape(entry, OVERRIDE_ENTRY, path);
    const days = (Date.parse(entry.until) - Date.parse(entry.grantedAt)) / DAY_MS;
    if (days <= 0) fail(`${path}.until`, "must be after grantedAt");
    if (days > MAX_OVERRIDE_DAYS) {
      fail(`${path}.until`, `must be at most ${MAX_OVERRIDE_DAYS} days after grantedAt`);
    }
  });
}

/** The maturity level the tech lead confirmed (#1209), who did and on which day. */
const CONFIRMED_LEVEL = {
  confirmed: leaf(
    "a whole number from 0 to 4",
    (value) => Number.isInteger(value) && value >= 0 && value <= 4,
  ),
  confirmedBy: nonEmptyString,
  confirmedAt: isoDate,
};

/** The optional `level`; absent means no level is confirmed. */
function levelModel(policy) {
  if (Object.hasOwn(policy, "level")) checkShape(policy.level, CONFIRMED_LEVEL, "level");
}

/** Expected shape of `.aletha/policy.json`: nested objects of key → check. */
const SHAPE = {
  schema: oneOf(1),
  // `board` is required unless the tracker is `local` (`trackerModel`).
  branchPrefix: nonEmptyString,
  wip: {
    maxInProgress: positiveInteger,
  },
  protectedPaths: patternList,
  autoMerge: {
    enabled: leaf("a boolean", (value) => typeof value === "boolean"),
    mode: oneOf("native", "poll"),
    method: oneOf("merge", "squash", "rebase"),
  },
};

/** Who switched auto-merge on before the level that unlocks it, when, and why. */
const AUTO_MERGE_OVERRIDE = {
  grantedBy: nonEmptyString,
  grantedAt: isoDate,
  reason: nonEmptyString,
};

/**
 * Whether the policy names a level that unlocks auto-merge (3 or more), confirmed or by a dated
 * override (#1216). A malformed one counts as none here; `levelModel` and `overridesModel` name it.
 */
function namesMergeLevel({ level, overrides }) {
  const rules = Array.isArray(overrides) ? overrides.map((entry) => entry?.rule) : [];
  return level?.confirmed >= 3 || rules.some((rule) => rule === "level:3" || rule === "level:4");
}

/**
 * `autoMerge.override` (#463): required while `autoMerge.enabled` is true and the policy names no
 * level that unlocks auto-merge, optional otherwise, and checked whenever it is present.
 */
function autoMergeOverrideModel(policy) {
  const { autoMerge } = policy;
  if (Object.hasOwn(autoMerge, "override")) {
    checkShape(autoMerge.override, AUTO_MERGE_OVERRIDE, "autoMerge.override");
  } else if (autoMerge.enabled && !namesMergeLevel(policy)) {
    fail("autoMerge.override", "is missing");
  }
}

function checkShape(value, shape, path) {
  if (typeof shape === "function") {
    shape(value, path);
    return;
  }
  if (typeOf(value) !== "object") fail(path, `must be an object, got ${typeOf(value)}`);
  for (const [key, sub] of Object.entries(shape)) {
    const keyPath = path ? `${path}.${key}` : key;
    if (!Object.hasOwn(value, key)) fail(keyPath, "is missing");
    checkShape(value[key], sub, keyPath);
  }
}

/** Validates a parsed policy object; throws an Error naming the dotted key path. */
export function validatePolicy(policy) {
  checkShape(policy, SHAPE, "");
  autoMergeOverrideModel(policy);
  codeOwnerModel(policy);
  identityModel(policy);
  trackerModel(policy);
  baseModel(policy);
  overridesModel(policy);
  levelModel(policy);
  usageModel(policy);
  decisionModel(policy);
  return policy;
}

/** Reads and validates `.aletha/policy.json` under `root`. */
export function loadPolicy(root = ROOT) {
  let text;
  try {
    text = readFileSync(join(root, POLICY_FILE), "utf8");
  } catch (error) {
    throw new Error(`${POLICY_FILE}: cannot read (${error.message})`, { cause: error });
  }
  let policy;
  try {
    policy = JSON.parse(text);
  } catch (error) {
    throw new Error(`${POLICY_FILE}: invalid JSON (${error.message})`, { cause: error });
  }
  return validatePolicy(policy);
}
