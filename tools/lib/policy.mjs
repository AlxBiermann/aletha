import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT } from "./sh.mjs";

export const POLICY_FILE = ".trellis/policy.json";

/** Expected shape of `.trellis/policy.json`: key path → type. */
const SHAPE = {
  schema: "number",
  board: {
    owner: "string",
    number: "number",
    repo: "string",
  },
  branchPrefix: "string",
  wip: {
    maxInProgress: "number",
  },
  protectedPaths: "string[]",
  autoMerge: {
    enabled: "boolean",
    mode: "string",
    method: "string",
    override: {
      grantedBy: "string",
      grantedAt: "string",
      reason: "string",
    },
  },
};

const AUTO_MERGE_MODES = ["native", "poll"];

function typeOf(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function checkShape(value, shape, path) {
  if (typeof shape === "object") {
    if (typeOf(value) !== "object") {
      throw new Error(`${POLICY_FILE}: "${path}" must be an object, got ${typeOf(value)}`);
    }
    for (const [key, sub] of Object.entries(shape)) {
      const keyPath = path ? `${path}.${key}` : key;
      if (!Object.hasOwn(value, key)) throw new Error(`${POLICY_FILE}: missing key "${keyPath}"`);
      checkShape(value[key], sub, keyPath);
    }
    return;
  }
  if (shape === "string[]") {
    if (!Array.isArray(value)) {
      throw new Error(
        `${POLICY_FILE}: "${path}" must be an array of strings, got ${typeOf(value)}`,
      );
    }
    value.forEach((item, i) => {
      if (typeof item !== "string" || item === "") {
        throw new Error(`${POLICY_FILE}: "${path}[${i}]" must be a non-empty string`);
      }
    });
    return;
  }
  if (typeOf(value) !== shape) {
    throw new Error(`${POLICY_FILE}: "${path}" must be a ${shape}, got ${typeOf(value)}`);
  }
}

// `tools/lib/glob.mjs` treats these literally, so a pattern using them silently matches nothing.
const UNSUPPORTED_GLOB = /[{}[\]!]/;

/** Validates a parsed policy object; throws an Error naming the key path. */
export function validatePolicy(policy) {
  checkShape(policy, SHAPE, "");
  if (!AUTO_MERGE_MODES.includes(policy.autoMerge.mode)) {
    throw new Error(
      `${POLICY_FILE}: "autoMerge.mode" must be one of ${AUTO_MERGE_MODES.join(", ")}, got "${policy.autoMerge.mode}"`,
    );
  }
  if (policy.protectedPaths.length === 0) {
    throw new Error(`${POLICY_FILE}: "protectedPaths" must list at least one pattern`);
  }
  policy.protectedPaths.forEach((pattern, i) => {
    const char = UNSUPPORTED_GLOB.exec(pattern)?.[0];
    if (char !== undefined) {
      throw new Error(
        `${POLICY_FILE}: "protectedPaths[${i}]" uses unsupported glob syntax "${char}" in "${pattern}"; only *, ? and ** are supported`,
      );
    }
  });
  return policy;
}

/** Reads and validates `.trellis/policy.json` under `root`. */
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
