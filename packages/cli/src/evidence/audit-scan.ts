import { Script, createContext } from "node:vm";
import type { BoundedMatch, BoundedMatcher } from "@aletha/core";

// The evidence audit's preflight (#1109): the secret families and byte handling of Stage 0's
// `gate:secrets` (`tools/gate/checks/secrets.mjs`), copied here because a package never imports
// `tools/`; `audit-scan.test.ts` pins that both find the same. And the bounded matcher core's
// `buildEvidenceAuditQuestion` takes: a stored pattern is data, run in its own V8 context under a
// time limit. A clean scan is no permission to disclose and no proof that a text holds no secret.

/** Pattern families as Stage 0 has them; `prefix` is the only part of a match a finding names. */
const SECRET_FAMILIES = [
  { family: "GitHub token", regex: /(?<![\w-])(gh[pour]_)[A-Za-z0-9]{36}(?![\w-])/g },
  { family: "GitHub installation token", regex: /(?<![\w-])(ghs_)[A-Za-z0-9._-]{36,}/g },
  {
    family: "GitHub fine-grained token",
    regex: /(?<![\w-])(github_pat_)[A-Za-z0-9_]{82}(?![\w-])/g,
  },
  { family: "AWS access key id", regex: /(?<![A-Za-z0-9])(AKIA|ASIA)[A-Z0-9]{16}(?![A-Za-z0-9])/g },
  {
    family: "private key",
    regex: /(-----BEGIN )(?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g,
  },
  { family: "Slack token", regex: /(?<![\w-])(xox[abprs]-)[A-Za-z0-9-]{10,}/g },
  { family: "npm token", regex: /(?<![\w-])(npm_)[A-Za-z0-9]{36}(?![\w-])/g },
] as const;

/** One secret-shaped match: its line (from 1), family and prefix, never the secret. */
export interface SecretFinding {
  readonly line: number;
  readonly family: string;
  readonly prefix: string;
}

function findSecrets(text: string): SecretFinding[] {
  const findings: SecretFinding[] = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    for (const { family, regex } of SECRET_FAMILIES) {
      for (const match of line.matchAll(regex)) {
        findings.push({ line: i + 1, family, prefix: match[1] ?? "" });
      }
    }
  });
  return findings;
}

/**
 * Findings in `bytes` read as latin1, so a NUL or invalid UTF-8 byte next to a secret cannot hide
 * it; text with NUL bytes (UTF-16) is scanned again without them. As Stage 0's `findSecretsInBytes`.
 */
export function findSecretsInBytes(bytes: Uint8Array): SecretFinding[] {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("latin1");
  const findings = findSecrets(text);
  if (!text.includes("\0")) return findings;
  const seen = new Set(findings.map((f) => `${String(f.line)}\0${f.family}`));
  for (const finding of findSecrets(text.replaceAll("\0", ""))) {
    if (!seen.has(`${String(finding.line)}\0${finding.family}`)) findings.push(finding);
  }
  return findings.sort((a, b) => a.line - b.line);
}

/** The longest pattern the matcher evaluates, in UTF-16 units. */
const PATTERN_CHARS = 1_024;
/** The longest text the matcher searches, in UTF-16 units. */
const TEXT_CHARS = 1_048_576;
/** Milliseconds one search may take before the matcher gives up. */
const MATCH_MS = 100;

/**
 * Whether the matcher refuses `pattern` before it runs: longer than `PATTERN_CHARS`, not a regular
 * expression with flag `m` (as `runFailure` compiles it), or with a backreference (`\1`, `\k<…>`),
 * whose matching has no polynomial bound. The check reads the source and refuses a `\\1` too.
 */
export function unsafePattern(pattern: string): boolean {
  if (pattern.length > PATTERN_CHARS || /\\(?:[1-9]|k<)/.test(pattern)) return true;
  try {
    new RegExp(pattern, "m");
    return false;
  } catch (error) {
    if (error instanceof SyntaxError) return true;
    throw error;
  }
}

const SEARCH = new Script(
  "(() => { const m = new RegExp(pattern, 'm').exec(text); return m === null ? null : [m.index, m[0].length]; })()",
);

/**
 * A `BoundedMatcher`: the first match of `pattern` (flag `m`, as `runFailure`) in `text`, run in a
 * V8 context of its own that holds only the two strings, and stopped after `MATCH_MS`.
 * `"refused"` for an unsafe pattern (`unsafePattern`), a text longer than `TEXT_CHARS`, or a
 * search that did not finish in time.
 */
export function boundedMatcher(): BoundedMatcher {
  const context = createContext(Object.create(null) as object);
  return (pattern, text): BoundedMatch => {
    if (unsafePattern(pattern) || text.length > TEXT_CHARS) return "refused";
    Object.assign(context, { pattern, text });
    try {
      const found: unknown = SEARCH.runInContext(context, { timeout: MATCH_MS });
      if (found === null) return null;
      const [index, length] = found as [number, number];
      return { index, length };
    } catch (error) {
      // The timeout error comes from the context's realm: no `instanceof Error` there.
      if ((error as { code?: unknown } | null)?.code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
        return "refused";
      }
      throw error;
    } finally {
      Object.assign(context, { pattern: "", text: "" });
    }
  };
}
