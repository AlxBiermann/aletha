import { z } from "zod";
import { RatchetInputError, keyPath, parseWith } from "./baseline.ts";

/**
 * SARIF 2.1.0 logs as the ratchet reads them (#694): one entry per file, in the shape
 * `countViolations` takes for ESLint's results, so ruff, golangci-lint, clippy, PMD, Psalm and the
 * like feed the same baseline. Only the fields read here are declared; every other one is ignored.
 */

/** One violation of a SARIF result: its rule id `<tool>/<rule>`, or null when it names none. */
export interface SarifMessage {
  readonly ruleId: string | null;
  readonly message: string;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
}

/** The violations of one file; `filePath` relative to the working directory or absolute. */
export interface SarifFileResult {
  readonly filePath: string;
  readonly messages: readonly SarifMessage[];
}

/** SARIF's index fields: `-1`, their default, means "no index". */
const index = z
  .number()
  .int()
  .min(-1)
  .optional()
  .transform((value) => (value === -1 ? undefined : value));

/**
 * The most violations one log may expand to, `occurrenceCount` included. A log above it is refused
 * before it is expanded, so a small log cannot claim millions of occurrences and exhaust memory.
 */
const MAX_OCCURRENCES = 1_000_000;

const artifactLocationSchema = z.looseObject({
  uri: z.string().min(1).optional(),
  uriBaseId: z.string().min(1).optional(),
  index,
});
type ArtifactLocation = z.infer<typeof artifactLocationSchema>;

const resultSchema = z.looseObject({
  ruleId: z.string().min(1, "expected a non-empty rule id").optional(),
  ruleIndex: index,
  rule: z
    .looseObject({
      id: z.string().min(1).optional(),
      index,
      toolComponent: z
        .looseObject({ index, name: z.string().optional(), guid: z.string().optional() })
        .optional(),
    })
    .optional(),
  kind: z.string().optional(),
  occurrenceCount: z.number().int().min(1).optional(),
  message: z.looseObject({ text: z.string().optional(), id: z.string().optional() }).optional(),
  locations: z
    .array(
      z.looseObject({
        physicalLocation: z
          .looseObject({
            artifactLocation: artifactLocationSchema.optional(),
            region: z
              .looseObject({
                startLine: z.number().int().optional(),
                startColumn: z.number().int().optional(),
              })
              .optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});
type Result = z.infer<typeof resultSchema>;

const runSchema = z.looseObject({
  tool: z.looseObject({
    driver: z.looseObject({
      name: z.string().min(1, "expected the tool's name, the prefix of its rule ids"),
      rules: z.array(z.looseObject({ id: z.string().min(1) })).optional(),
    }),
  }),
  invocations: z.array(z.looseObject({ executionSuccessful: z.boolean().optional() })).optional(),
  originalUriBaseIds: z
    .record(
      z.string(),
      z.looseObject({ uri: z.string().min(1).optional(), uriBaseId: z.string().optional() }),
    )
    .optional(),
  artifacts: z.array(z.looseObject({ location: artifactLocationSchema.optional() })).optional(),
  results: z.array(resultSchema, {
    error: (issue) =>
      issue.input === undefined || issue.input === null
        ? "missing: a run without results did not determine them; let the tool write its results (an empty list when it found nothing)"
        : "expected an array of results",
  }),
});
type Run = z.infer<typeof runSchema>;

const logSchema = z.looseObject({
  version: z.literal("2.1.0", { error: "expected SARIF version 2.1.0" }),
  runs: z.array(runSchema).min(1, "expected at least one run"),
});

/** A URI that starts with a scheme; group 1 is the scheme. */
const SCHEME = /^([a-z][a-z0-9+.-]*):/i;

/** A resolved value, or the key path and message of why it cannot be. */
type Resolved<T> = { readonly value: T } | { readonly path: PropertyKey[]; readonly issue: string };

const failed = (path: PropertyKey[], issue: string): Resolved<never> => ({ path, issue });

/**
 * Whether `result`'s rule reference points into a tool extension (`run.tool.extensions`) instead of
 * the driver: a `toolComponent` with an index, a guid, or a name other than the driver's.
 */
function inExtension(run: Run, result: Result): boolean {
  const component = result.rule?.toolComponent;
  if (component === undefined) return false;
  const { index: position, guid, name } = component;
  return (
    position !== undefined ||
    guid !== undefined ||
    (name ?? run.tool.driver.name) !== run.tool.driver.name
  );
}

/** The rule `result` points at by index, in the driver's rules; null when it names none. */
function ruleByIndex(run: Run, result: Result, at: PropertyKey[]): Resolved<string | null> {
  const { ruleIndex, rule } = result;
  const position = ruleIndex ?? rule?.index;
  if (position === undefined) return { value: null };
  if (inExtension(run, result)) {
    const issue = "a rule of a tool extension is not read by index; let the tool write ruleId";
    return failed([...at, "rule", "toolComponent"], issue);
  }
  const found = run.tool.driver.rules?.[position];
  if (found !== undefined) return { value: `${run.tool.driver.name}/${found.id}` };
  const key = ruleIndex === undefined ? ["rule", "index"] : ["ruleIndex"];
  return failed([...at, ...key], `rule ${String(position)} is not in tool.driver.rules`);
}

/** The rule id of `result`, prefixed with its tool; null when the result names no rule. */
function ruleIdOf(run: Run, result: Result, at: PropertyKey[]): Resolved<string | null> {
  const named = result.ruleId ?? result.rule?.id;
  if (named === undefined) return ruleByIndex(run, result, at);
  return { value: `${run.tool.driver.name}/${named}` };
}

/** Where a URI is being resolved: its run, the key of the `uriBaseId` at hand, the bases seen. */
interface UriChain {
  readonly runAt: PropertyKey[];
  readonly at: PropertyKey[];
  readonly seen: readonly string[];
}

/** `uri` below the base URI `base`: RFC 3986 resolution when the base is absolute. */
function below(base: string, uri: string, baseAt: PropertyKey[]): Resolved<string> {
  const folder = base.endsWith("/") ? base : `${base}/`;
  if (!SCHEME.test(folder)) return { value: uri.startsWith("/") ? uri : `${folder}${uri}` };
  const url = URL.parse(uri, folder);
  if (url === null) return failed(baseAt, `"${base}" is not a valid base URI`);
  return { value: url.href };
}

/** `uri` against the base `baseId` names, following chained bases until one is absolute. */
function againstBase(
  run: Run,
  uri: string,
  baseId: string | undefined,
  { runAt, at, seen }: UriChain,
): Resolved<string> {
  if (baseId === undefined || SCHEME.test(uri)) return { value: uri };
  const base = run.originalUriBaseIds?.[baseId];
  const baseAt = [...runAt, "originalUriBaseIds", baseId];
  if (base === undefined) return failed(at, `"${baseId}" is not in originalUriBaseIds`);
  if (seen.includes(baseId)) return failed(baseAt, "the uriBaseId chain returns to itself");
  if (base.uri === undefined) return failed(baseAt, "has no uri, so a path below it is unknown");
  const joined = below(base.uri, uri, baseAt);
  if (!("value" in joined)) return joined;
  const next = { runAt, at: [...baseAt, "uriBaseId"], seen: [...seen, baseId] };
  return againstBase(run, joined.value, base.uriBaseId, next);
}

/** Decode only the path, but name the whole URI if its percent-encoding is invalid. */
function decodePath(encoded: string, uri: string, at: PropertyKey[]): Resolved<string> {
  try {
    return { value: decodeURIComponent(encoded) };
  } catch (error) {
    if (error instanceof URIError) return failed(at, `"${uri}" is not a valid URI`);
    throw error;
  }
}

/**
 * A resolved URI as a file path: a `file:` URI absolute, anything else relative; both
 * percent-decoded and without query or fragment.
 */
function toFilePath(uri: string, at: PropertyKey[]): Resolved<string> {
  const scheme = SCHEME.exec(uri)?.[1];
  if (scheme === undefined) return decodePath(uri.replace(/[?#].*$/s, ""), uri, at);
  if (scheme.toLowerCase() !== "file") {
    return failed(at, `"${uri}" is no file URI and no relative path`);
  }
  const url = URL.parse(uri);
  if (url === null) return failed(at, `"${uri}" is not a valid URI`);
  if (url.host !== "" && url.host !== "localhost") {
    return failed(at, `"${uri}" names the host "${url.host}": only local files can be counted`);
  }
  const path = decodePath(url.pathname, uri, at);
  if ("value" in path && /^\/[A-Za-z]:\//.test(path.value)) return { value: path.value.slice(1) };
  return path;
}

/** An artifact location and the key path it was read from. */
interface Located {
  readonly location: ArtifactLocation;
  readonly at: PropertyKey[];
}

/** The artifact location `location` stands for: its own, or the one of `run.artifacts[index]`. */
function artifactOf(run: Run, { location, at }: Located, runAt: PropertyKey[]): Resolved<Located> {
  if (location.uri !== undefined || location.index === undefined)
    return { value: { location, at } };
  const artifact = run.artifacts?.[location.index]?.location;
  if (artifact === undefined) {
    return failed([...at, "index"], `artifact ${String(location.index)} is not in run.artifacts`);
  }
  return { value: { location: artifact, at: [...runAt, "artifacts", location.index, "location"] } };
}

/** The file path of `result`'s first location; a result without one cannot be counted per file. */
function filePathOf(run: Run, result: Result, at: PropertyKey[]): Resolved<string> {
  const runAt = at.slice(0, 2);
  const location = result.locations?.[0]?.physicalLocation?.artifactLocation;
  const missing =
    "a result without a file location cannot be counted per file; let the tool report where it found it";
  if (location === undefined) return failed([...at, "locations"], missing);
  const locationAt = [...at, "locations", 0, "physicalLocation", "artifactLocation"];
  const artifact = artifactOf(run, { location, at: locationAt }, runAt);
  if (!("value" in artifact)) return artifact;
  const { location: found, at: foundAt } = artifact.value;
  if (found.uri === undefined) return failed(foundAt, missing);
  const chain = { runAt, at: [...foundAt, "uriBaseId"], seen: [] };
  const uri = againstBase(run, found.uri, found.uriBaseId, chain);
  return "value" in uri ? toFilePath(uri.value, [...foundAt, "uri"]) : uri;
}

/** The message `result` reports under `ruleId`, with the start of its first location. */
function messageOf(result: Result, ruleId: string | null): SarifMessage {
  const region = result.locations?.[0]?.physicalLocation?.region;
  return {
    ruleId,
    message: result.message?.text ?? result.message?.id ?? "",
    line: region?.startLine,
    column: region?.startColumn,
  };
}

/** The `<key path>: <message>` lines of the failed ones among `resolved`. */
function issueLines(...resolved: readonly Resolved<unknown>[]): string[] {
  return resolved.flatMap((one) => ("value" in one ? [] : [`${keyPath(one.path)}: ${one.issue}`]));
}

/** What reading a log collects: the messages per file, the problems, the occurrences so far. */
interface Collected {
  readonly files: Map<string, SarifMessage[]>;
  readonly issues: string[];
  occurrences: number;
}

/**
 * Adds `message` to `filePath` once per occurrence of `result`. The result that takes the log past
 * the bound is the one problem reported for it, keyed on its `occurrenceCount` when it has one;
 * nothing is added from there on.
 */
function addOccurrences(
  into: Collected,
  { filePath, message }: { readonly filePath: string; readonly message: SarifMessage },
  result: Result,
  at: PropertyKey[],
): void {
  const before = into.occurrences;
  into.occurrences += result.occurrenceCount ?? 1;
  if (before > MAX_OCCURRENCES) return;
  if (into.occurrences > MAX_OCCURRENCES) {
    const key = result.occurrenceCount === undefined ? at : [...at, "occurrenceCount"];
    const issue = `the log passes the ${String(MAX_OCCURRENCES)} occurrences one log may hold here; split it into several logs, by file`;
    into.issues.push(`${keyPath(key)}: ${issue}`);
    return;
  }
  const messages = into.files.get(filePath) ?? [];
  for (let n = into.occurrences - before; n > 0; n--) messages.push(message);
  into.files.set(filePath, messages);
}

/**
 * Adds the violations of run `r` to `into`, one message per occurrence, and every problem to its
 * issues. A run whose tool did not finish (`executionSuccessful: false`) is a problem: its results
 * are incomplete, so reading them would let violations through.
 */
function readRun(run: Run, r: number, into: Collected): void {
  const failedAt = run.invocations?.findIndex((one) => one.executionSuccessful === false) ?? -1;
  if (failedAt >= 0) {
    const issue = "false: the tool did not finish, so its results are incomplete; fix its run";
    into.issues.push(
      `${keyPath(["runs", r, "invocations", failedAt, "executionSuccessful"])}: ${issue}`,
    );
    return;
  }
  run.results.forEach((result, i) => {
    if (result.kind === "pass" || result.kind === "notApplicable") return;
    const at = ["runs", r, "results", i];
    const ruleId = ruleIdOf(run, result, at);
    const filePath = filePathOf(run, result, at);
    if (!("value" in ruleId) || !("value" in filePath)) {
      into.issues.push(...issueLines(ruleId, filePath));
      return;
    }
    const read = { filePath: filePath.value, message: messageOf(result, ruleId.value) };
    addOccurrences(into, read, result, at);
  });
}

/**
 * Reads a parsed SARIF 2.1.0 log into one entry per file, files in the order they first appear,
 * every run of the log merged. Results of kind `pass` and `notApplicable` are dropped; every other
 * result counts `occurrenceCount` times, a suppressed one too (the ratchet's protected config is
 * where a rule is switched off), up to `MAX_OCCURRENCES` per log. Throws a `RatchetInputError`
 * with one `<key path>: <message>` line per problem.
 */
export function parseSarifResults(input: unknown): SarifFileResult[] {
  const log = parseWith(logSchema, input);
  const into: Collected = { files: new Map(), issues: [], occurrences: 0 };
  log.runs.forEach((run, r) => {
    readRun(run, r, into);
  });
  if (into.issues.length > 0) throw new RatchetInputError(into.issues);
  return [...into.files].map(([filePath, messages]) => ({ filePath, messages }));
}
