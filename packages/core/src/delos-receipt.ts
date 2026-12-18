import { z } from "zod";
import { DELOS_RECEIPTS_ROOT } from "./evidence.ts";
import { DEFAULT_BASE, ISOLATIONS } from "./gate-config.ts";
import type { Isolation } from "./gate-config.ts";
import { protectedFiles } from "./policy-paths.ts";

// The Delos receipt check (#585), its pure part: the receipt and bundle schemas, their canonical
// form, the verdict in rule order and its report line. Written from the Delos spec alone
// (AlxBiermann/delos `docs/architecture/receipt.md` and the sections "Beleg-Hülle" and "Quittung
// im Repo" of `docs/architecture/contracts.md`, commit b6b1596); nothing is imported from Delos.
// Reading the files and keys from git and sha256 and signature checks are handed in by the caller.

/** Signature algorithms: a key file (`ed25519`) or an instance's KMS key (`ecdsa-p256-sha256`). */
const ALGS = ["ed25519", "ecdsa-p256-sha256"] as const;
export type SignatureAlg = (typeof ALGS)[number];

/** Byte caps, checked before parsing: a larger file is `<file>-invalid`. */
export const DELOS_FILE_CAPS = { receipt: 16_384, bundle: 33_554_432, key: 16_384 } as const;

const ULID = "[0-7][0-9A-HJKMNP-TV-Z]{25}";
const HEX64 = /^[0-9a-f]{64}$/;
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
/** Characters that can rewrite a terminal line or disguise text: controls, separators, bidi. */
const INVISIBLE = "[\\p{Cs}\\p{Cc}\\p{Zl}\\p{Zp}\\u202A-\\u202E\\u2066-\\u2069]";
const HAS_INVISIBLE = new RegExp(INVISIBLE, "u");

const bundleId = z.string().regex(new RegExp(`^bel_${ULID}$`), "expected bel_ plus a ULID");
const sha256 = z.string().regex(HEX64, "expected 64 lowercase hex digits");
const isolation = z.enum(ISOLATIONS);
const issueNumber = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);

const signatureSchema = z.strictObject({
  alg: z.enum(ALGS),
  keyId: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}:[A-Za-z0-9._-]{1,95}$/, "expected <origin>:<name>"),
  // 64 bytes in standard base64 with padding: the last digit before `==` carries 4 bits only.
  value: z.string().regex(/^[A-Za-z0-9+/]{85}[AQgw]==$/, "expected 64 bytes in base64"),
});

/** An http(s) URL of at most 2048 characters, without a character of `INVISIBLE`. */
const reportUrl = z
  .string()
  .max(2048)
  .refine((value) => !HAS_INVISIBLE.test(value), "expected no control or bidi characters")
  .refine((value) => /^https?:$/.test(URL.parse(value)?.protocol ?? ""), "expected an http(s) URL");

export const delosReceiptSchema = z.strictObject({
  schema: z.literal(1),
  bundleId,
  bundleSha256: sha256,
  signature: signatureSchema,
  changeHash: sha256,
  isolation,
  reportUrl,
});
export type DelosReceipt = z.infer<typeof delosReceiptSchema>;

/**
 * Delos's `RelativePosixPath` of at most 1024 characters: no leading `/`, `~` or drive letter, no
 * backslash, no character of `INVISIBLE`, no blank, `.` or `..` segment.
 */
const relativePath = z
  .string()
  .max(1024)
  .refine(
    (path) =>
      !/^(?:\/|~|[A-Za-z]:)/.test(path) &&
      !path.includes("\\") &&
      !HAS_INVISIBLE.test(path) &&
      path.split("/").every((part) => part.trim() !== "" && part !== "." && part !== ".."),
    "expected a relative POSIX path",
  );

const ROLES = [
  "aletha-evidence",
  "transcript",
  "video",
  "video-chapters",
  "screenshot",
  "trace",
  "review",
  "gate-result",
  "feature-map",
  "network",
] as const;

const fileSchema = z.strictObject({
  path: relativePath.refine((path) => path !== "bundle.json", "bundle.json never lists itself"),
  role: z.enum(ROLES),
  sha256,
  bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});

const filesSchema = z
  .array(fileSchema)
  .min(1)
  .max(10_000)
  .superRefine((files, ctx) => {
    const seen = new Set<string>();
    files.forEach(({ path }, index) => {
      if (seen.has(path)) ctx.addIssue({ code: "custom", path: [index, "path"], message: "twice" });
      seen.add(path);
    });
  });

// `isolation` is `none` exactly when `backend` is: a `delos push` without a sandbox, which has no
// `readyMs` and no `baseImage`.
const runSchema = z
  .strictObject({
    id: z.string().regex(new RegExp(`^run_${ULID}$`), "expected run_ plus a ULID"),
    backend: z.string().regex(NAME),
    isolation,
    region: z.string().regex(NAME),
    readyMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    baseImage: z
      .string()
      .max(512)
      .regex(/^(?:[^@\s]+@)?sha256:[0-9a-f]{64}$/)
      .optional(),
  })
  .refine((run) => (run.backend === "none") === (run.isolation === "none"), {
    path: ["isolation"],
    message: "none exactly with backend none",
  })
  .refine(
    (run) => run.backend !== "none" || (run.readyMs === null && run.baseImage === undefined),
    {
      path: ["readyMs"],
      message: "a push has no readyMs or baseImage",
    },
  );

export const delosBundleSchema = z.strictObject({
  schema: z.literal(1),
  id: bundleId,
  // A GitHub `<owner>/<name>`: Delos's `RepoSlug`.
  repo: z
    .string()
    .regex(
      /^(?=[A-Za-z0-9-]{1,39}\/)[A-Za-z0-9](?:-?[A-Za-z0-9])*\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/,
      "expected a GitHub <owner>/<name>",
    ),
  commit: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, "expected 40 or 64 lowercase hex"),
  changeHash: sha256,
  issue: issueNumber,
  pr: issueNumber.nullable(),
  featureMap: z.strictObject({ app: z.string().regex(NAME), sha256 }).nullable(),
  run: runSchema,
  verdict: z.strictObject({
    reviewer: z.enum(["approve", "changes-requested"]).nullable(),
    proofs: z.enum(["pass", "fail"]),
    gate: z.enum(["green", "red"]).nullable(),
  }),
  files: filesSchema,
  createdAt: z.iso.datetime(),
  signature: signatureSchema,
});
export type DelosBundle = z.infer<typeof delosBundleSchema>;

/**
 * The canonical form of a JSON value: `JSON.stringify` without spaces, every object's keys sorted
 * by UTF-16 code units, arrays in order. RFC 8785 for these schemas: their numbers are integers
 * below 2^53 and their keys ASCII.
 */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const entries = Object.entries(value).filter(([, item]) => item !== undefined);
  entries.sort(([a], [b]) => (a < b ? -1 : 1));
  return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`).join(",")}}`;
}

/**
 * A file as read: absent, larger than its cap (`DELOS_FILE_CAPS`), no regular file (a directory,
 * a symlink, a tree), or its UTF-8 text. Only `missing` counts as absent; the others are invalid.
 */
export type DelosFile = "missing" | "oversize" | "irregular" | { readonly text: string };

/** What core cannot do itself: sha256 and the key and signature checks of `node:crypto`. */
export interface ReceiptCrypto {
  /** sha256 of `text` (UTF-8) as 64 lowercase hex digits. */
  readonly sha256: (text: string) => string;
  /** Whether `pem` is an SPKI PEM public key of the type `alg` needs (Ed25519, P-256). */
  readonly keyFits: (alg: SignatureAlg, pem: string) => boolean;
  /** Whether `value` signs `signedText` (UTF-8) under `pem`; for ECDSA, `r‖s` with a low `s`. */
  readonly verify: (alg: SignatureAlg, pem: string, signedText: string, value: string) => boolean;
}

export interface ReceiptInput {
  /** `<N>` of the ticket branch. */
  readonly issue: number;
  readonly minIsolation: Isolation;
  /** `board.repo` on `refs/remotes/origin/main`; null when that ref or its policy is missing. */
  readonly repo: string | null;
  /** CI's own repository (`GITHUB_REPOSITORY`), compared like `repo`. */
  readonly ciRepo?: string;
  /** `.delos/receipts/<N>.json` and `.delos/receipts/<N>.bundle.json` of the work tree. */
  readonly receipt: DelosFile;
  readonly bundle: DelosFile;
  /** `.delos/keys/<origin>/<name>.pub` on `refs/remotes/origin/main` for `keyId` `<origin>:<name>`. */
  readonly key: (keyId: string) => DelosFile;
  /** The branch's change key now; called only when rule `stale` is reached. */
  readonly currentChangeHash: () => string;
}

/** The rules in the order the spec checks them; the first broken one is the verdict. */
export type ReceiptRule =
  | "base-missing"
  | "receipt-missing"
  | "receipt-invalid"
  | "bundle-missing"
  | "bundle-invalid"
  | "bundle-hash"
  | "receipt-mismatch"
  | "key-missing"
  | "key-invalid"
  | "signature"
  | "repo"
  | "issue"
  | "stale"
  | "verdict"
  | "isolation";

export interface ReceiptBroken {
  readonly ok: false;
  readonly rule: ReceiptRule;
  readonly detail: string;
}

export interface ReceiptCurrent {
  readonly ok: true;
  readonly bundleId: string;
  readonly issue: number;
  readonly keyId: string;
  /** Signed with a `local:` key: proves only access to a key file on some machine. */
  readonly local: boolean;
  readonly isolation: Isolation;
  /** Not signed: a link, never proof. */
  readonly reportUrl: string;
}

export type ReceiptResult = ReceiptCurrent | ReceiptBroken;

function broken(rule: ReceiptRule, detail: string): ReceiptBroken {
  return { ok: false, rule, detail };
}

type Parsed<T> = { readonly ok: true; readonly value: T } | ReceiptBroken;

/** Why the file `path` was not read: no regular file, or larger than `cap`. */
function unread(file: "oversize" | "irregular", path: string, cap: number): string {
  if (file === "irregular") return `${path} is not a regular file`;
  return `${path} is larger than ${String(cap)} bytes`;
}

/** Only malformed JSON yields `undefined`; even `null` must go through the schema. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** `file` (named `path`) parsed with `schema`, or the rule `<name>-missing` or `<name>-invalid`. */
function parseFile<T>(
  file: DelosFile,
  schema: z.ZodType<T>,
  name: "receipt" | "bundle",
  path: string,
): Parsed<T> {
  if (file === "missing") return broken(`${name}-missing`, `${path} is missing`);
  if (typeof file === "string")
    return broken(`${name}-invalid`, unread(file, path, DELOS_FILE_CAPS[name]));
  const json = parseJson(file.text);
  if (json === undefined) return broken(`${name}-invalid`, `${path} is not JSON`);
  const result = schema.safeParse(json);
  if (result.success) return { ok: true, value: result.data };
  const [first] = result.error.issues;
  const at = first?.path.join(".") ?? "";
  return broken(`${name}-invalid`, `${path}: ${at === "" ? "" : `${at}: `}${first?.message ?? ""}`);
}

/** Rules `bundle-hash` and `receipt-mismatch`: the receipt names this very bundle. */
function checkBinding(
  receipt: DelosReceipt,
  bundle: DelosBundle,
  crypto: ReceiptCrypto,
): ReceiptBroken | null {
  if (crypto.sha256(canonicalJson(bundle)) !== receipt.bundleSha256)
    return broken("bundle-hash", "the bundle's canonical sha256 is not the receipt's bundleSha256");
  const differs = [
    receipt.bundleId !== bundle.id && "bundleId",
    canonicalJson(receipt.signature) !== canonicalJson(bundle.signature) && "signature",
    receipt.changeHash !== bundle.changeHash && "changeHash",
    receipt.isolation !== bundle.run.isolation && "isolation",
    !(URL.parse(receipt.reportUrl)?.pathname ?? "").endsWith(`/${bundle.id}`) && "reportUrl",
  ].filter((field) => field !== false);
  if (differs.length === 0) return null;
  return broken("receipt-mismatch", `the bundle has another ${differs.join(", ")}`);
}

/** Rules `key-missing`, `key-invalid` and `signature`: a key pinned on main signed the bundle. */
function checkSignature(
  bundle: DelosBundle,
  input: ReceiptInput,
  crypto: ReceiptCrypto,
): ReceiptBroken | null {
  const { alg, keyId, value } = bundle.signature;
  const [origin = "", name = ""] = keyId.split(":");
  const path = `.delos/keys/${origin}/${name}.pub`;
  const key = input.key(keyId);
  if (key === "missing") return broken("key-missing", `${DEFAULT_BASE} has no ${path}`);
  if (typeof key === "string") return broken("key-invalid", unread(key, path, DELOS_FILE_CAPS.key));
  if (!crypto.keyFits(alg, key.text))
    return broken("key-invalid", `${path} is no SPKI PEM key for ${alg}`);
  // Signed: the canonical bundle with `signature` as `{ alg, keyId }`, so both are signed too.
  const signed = canonicalJson({ ...bundle, signature: { alg, keyId } });
  if (!crypto.verify(alg, key.text, signed, value))
    return broken("signature", `the bundle's signature does not verify against ${path}`);
  return null;
}

/** Rules `repo` to `isolation`: what the signed bundle says about this branch and run. */
function checkClaims(bundle: DelosBundle, input: ReceiptInput, repo: string): ReceiptBroken | null {
  // GitHub compares repositories ASCII case-insensitively.
  const lower = (slug: string) => slug.replace(/[A-Z]/g, (c) => c.toLowerCase());
  const differs = (want: string | undefined) =>
    want !== undefined && lower(want) !== lower(bundle.repo);
  const other = [repo, input.ciRepo].find(differs);
  if (other !== undefined) return broken("repo", `the bundle is for ${bundle.repo}, not ${other}`);
  if (bundle.issue !== input.issue)
    return broken(
      "issue",
      `the bundle is for #${String(bundle.issue)}, not #${String(input.issue)}`,
    );
  if (bundle.changeHash !== input.currentChangeHash())
    return broken("stale", "the branch changed since the run: its change key differs");
  const { reviewer, proofs, gate } = bundle.verdict;
  const failed = [
    proofs !== "pass" && `proofs ${proofs}`,
    gate === "red" && "gate red",
    reviewer === "changes-requested" && "reviewer changes-requested",
  ].filter((part) => part !== false);
  if (failed.length > 0) return broken("verdict", `the run did not pass: ${failed.join(", ")}`);
  const level = bundle.run.isolation;
  if (ISOLATIONS.indexOf(level) < ISOLATIONS.indexOf(input.minIsolation))
    return broken("isolation", `the run's isolation ${level} is below ${input.minIsolation}`);
  return null;
}

/**
 * The verdict on the Delos receipt of `input.issue`: the first rule broken in the spec's order,
 * or the current receipt. `input.currentChangeHash` is called only when rule `stale` is reached.
 */
export function checkReceipt(input: ReceiptInput, crypto: ReceiptCrypto): ReceiptResult {
  const { repo, issue } = input;
  if (repo === null)
    return broken("base-missing", `${DEFAULT_BASE} or its .aletha/policy.json is missing`);
  const base = `${DELOS_RECEIPTS_ROOT}${String(issue)}`;
  const receipt = parseFile(input.receipt, delosReceiptSchema, "receipt", `${base}.json`);
  if (!receipt.ok) return receipt;
  const bundle = parseFile(input.bundle, delosBundleSchema, "bundle", `${base}.bundle.json`);
  if (!bundle.ok) return bundle;
  const b = bundle.value;
  const fault =
    checkBinding(receipt.value, b, crypto) ??
    checkSignature(b, input, crypto) ??
    checkClaims(b, input, repo);
  if (fault !== null) return fault;
  const { keyId } = b.signature;
  const local = keyId.startsWith("local:");
  // Unsigned and written by whoever wrote the receipt: shown only as the URL parser normalizes it.
  const reportUrl = new URL(receipt.value.reportUrl).href;
  return { ok: true, bundleId: b.id, issue, keyId, local, isolation: b.run.isolation, reportUrl };
}

const RERUN = "run `delos run` or MCP `verify_run` again";

/** The fix a broken rule names. */
function fixOf(rule: ReceiptRule): string {
  if (rule === "base-missing") return "`git fetch origin main`";
  if (rule === "key-missing") return "pin the key on main under .delos/keys/<origin>/<name>.pub";
  if (rule === "key-invalid")
    return "pin an SPKI PEM key of the signature's alg on main under .delos/keys/<origin>/<name>.pub";
  return RERUN;
}

/** The line for `result`, as it reads before escaping. */
function reportLine(result: ReceiptResult): string {
  if (!result.ok) return `receipt ${result.rule}: ${result.detail}; fix: ${fixOf(result.rule)}`;
  const signed = result.local ? `locally signed (${result.keyId})` : `signed by ${result.keyId}`;
  return `receipt ok: ${result.bundleId} for #${String(result.issue)}, ${signed}, isolation ${result.isolation}; unsigned link ${result.reportUrl}`;
}

/** `INVISIBLE` plus format characters (`\p{Cf}`: marks, zero widths, BOM) a detail may quote. */
const UNPRINTABLE = new RegExp(`${INVISIBLE}|\\p{Cf}`, "gu");

/**
 * `text` with every character of `UNPRINTABLE` written as `\u{…}`, for text a line quotes that
 * someone else wrote (a key name from the receipt, a branch name): the line stays one line and
 * shows what it says.
 */
export function printable(text: string): string {
  const escape = (char: string) => `\\u{${(char.codePointAt(0) ?? 0).toString(16)}}`;
  return text.replace(UNPRINTABLE, escape);
}

/** The gate's line for `result`, `printable`: a detail can quote a key name from the receipt. */
export function receiptReport(result: ReceiptResult): string {
  return printable(reportLine(result));
}

/** The pattern that makes pinning a trust anchor need a human merge (`INITIAL_PROTECTED_PATHS`). */
const KEYS_PATTERN = ".delos/keys/**";

/** A pinned key's path with placeholders for its names: only a wildcard there covers every key. */
const KEY_PROBE = ".delos/keys/<origin>/<name>.pub";

/**
 * The reason to refuse when no pattern of `protectedPaths` (the policy on `DEFAULT_BASE`) covers
 * every `.delos/keys/<origin>/<name>.pub`, matched as `protectedFiles` matches; null when one
 * does. Without it an agent could pin its own trust anchor without a human merge. An explicit
 * `protectedPaths` pattern is required even when `agentPaths` already leaves the keys out: that
 * allowlist is matched case-sensitively and can change on its own, so the check fails safe and
 * never consults it (the placeholder probe could not be judged against it anyway).
 */
export function keysUnprotected(protectedPaths: readonly string[]): string | null {
  if (protectedFiles([KEY_PROBE], protectedPaths).length > 0) return null;
  return `${KEYS_PATTERN} is not a protected path in .aletha/policy.json on ${DEFAULT_BASE}. Fix: add "${KEYS_PATTERN}" to protectedPaths and merge it`;
}
