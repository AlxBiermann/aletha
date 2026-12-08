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

const index = z.number().int().nonnegative();

const artifactLocationSchema = z.looseObject({
  uri: z.string().min(1).optional(),
  uriBaseId: z.string().min(1).optional(),
  index: index.optional(),
});
type ArtifactLocation = z.infer<typeof artifactLocationSchema>;

const resultSchema = z.looseObject({
  ruleId: z.string().min(1, "expected a non-empty rule id").optional(),
  ruleIndex: index.optional(),
  rule: z.looseObject({ id: z.string().min(1).optional(), index: index.optional() }).optional(),
  kind: z.string().optional(),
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
  originalUriBaseIds: z
    .record(
      z.string(),
      z.looseObject({ uri: z.string().min(1).optional(), uriBaseId: z.string().optional() }),
    )
    .optional(),
  artifacts: z.array(z.looseObject({ location: artifactLocationSchema.optional() })).optional(),
  results: z.array(resultSchema, {
    error: (issue) =>
      issue.input === undefined
        ? "missing: a run without results did not determine them; let the tool write its results (an empty list when it found nothing)"
        : "expected an array of results",
  }),
});
type Run = z.infer<typeof runSchema>;

const logSchema = z.looseObject({
  version: z.literal("2.1.0", { error: "expected SARIF version 2.1.0" }),
  runs: z.array(runSchema).min(1, "expected at least one run"),
});

/** A resolved value, or the key path and message of why it cannot be. */
type Resolved<T> = { readonly value: T } | { readonly path: PropertyKey[]; readonly issue: string };

const failed = (path: PropertyKey[], issue: string): Resolved<never> => ({ path, issue });

/** The rule id of `result`, prefixed with its tool; null when the result names no rule. */
function ruleIdOf(run: Run, result: Result, at: PropertyKey[]): Resolved<string | null> {
  const prefix = (id: string) => ({ value: `${run.tool.driver.name}/${id}` });
  const named = result.ruleId ?? result.rule?.id;
  if (named !== undefined) return prefix(named);
  const ruleIndex = result.ruleIndex ?? result.rule?.index;
  if (ruleIndex === undefined) return { value: null };
  const rule = run.tool.driver.rules?.[ruleIndex];
  if (rule !== undefined) return prefix(rule.id);
  const key = result.ruleIndex === undefined ? ["rule", "index"] : ["ruleIndex"];
  return failed([...at, ...key], `rule ${String(ruleIndex)} is not in tool.driver.rules`);
}

/** Where a URI is being resolved: its run, the key of the `uriBaseId` at hand, the bases seen. */
interface UriChain {
  readonly runAt: PropertyKey[];
  readonly at: PropertyKey[];
  readonly seen: readonly string[];
}

/** `uri` against the base `baseId` names, following chained bases until one is absolute. */
function againstBase(
  run: Run,
  uri: string,
  baseId: string | undefined,
  { runAt, at, seen }: UriChain,
): Resolved<string> {
  if (baseId === undefined || /^[a-z][a-z0-9+.-]*:/i.test(uri)) return { value: uri };
  const base = run.originalUriBaseIds?.[baseId];
  const baseAt = [...runAt, "originalUriBaseIds", baseId];
  if (base === undefined) return failed(at, `"${baseId}" is not in originalUriBaseIds`);
  if (seen.includes(baseId)) return failed(baseAt, "the uriBaseId chain returns to itself");
  if (base.uri === undefined) return failed(baseAt, "has no uri, so a path below it is unknown");
  const joined = base.uri.endsWith("/") ? `${base.uri}${uri}` : `${base.uri}/${uri}`;
  const next = { runAt, at: [...baseAt, "uriBaseId"], seen: [...seen, baseId] };
  return againstBase(run, joined, base.uriBaseId, next);
}

/** A resolved URI as a file path: a `file:` URI absolute, anything else relative; both decoded. */
function toFilePath(uri: string, at: PropertyKey[]): Resolved<string> {
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(uri)?.[1];
  if (scheme !== undefined && scheme.toLowerCase() !== "file") {
    return failed(at, `"${uri}" is no file URI and no relative path`);
  }
  try {
    if (scheme === undefined) return { value: decodeURIComponent(uri) };
    const path = decodeURIComponent(new URL(uri).pathname);
    return { value: /^\/[A-Za-z]:\//.test(path) ? path.slice(1) : path };
  } catch {
    return failed(at, `"${uri}" is not a valid URI`);
  }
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

/** The message of `result` with its file, or the issue that keeps it from being counted. */
function readResult(
  run: Run,
  result: Result,
  at: PropertyKey[],
): Resolved<{ readonly filePath: string; readonly message: SarifMessage }> {
  const ruleId = ruleIdOf(run, result, at);
  if (!("value" in ruleId)) return ruleId;
  const filePath = filePathOf(run, result, at);
  if (!("value" in filePath)) return filePath;
  return { value: { filePath: filePath.value, message: messageOf(result, ruleId.value) } };
}

/**
 * Reads a parsed SARIF 2.1.0 log into one entry per file, files in the order they first appear,
 * every run of the log merged. Results of kind `pass` and `notApplicable` are dropped; every other
 * result counts, a suppressed one too (the ratchet's protected config is where a rule is switched
 * off). Throws a `RatchetInputError` with one `<key path>: <message>` line per problem.
 */
export function parseSarifResults(input: unknown): SarifFileResult[] {
  const log = parseWith(logSchema, input);
  const files = new Map<string, SarifMessage[]>();
  const issues: string[] = [];
  log.runs.forEach((run, r) => {
    run.results.forEach((result, i) => {
      if (result.kind === "pass" || result.kind === "notApplicable") return;
      const read = readResult(run, result, ["runs", r, "results", i]);
      if (!("value" in read)) {
        issues.push(`${keyPath(read.path)}: ${read.issue}`);
        return;
      }
      const messages = files.get(read.value.filePath) ?? [];
      messages.push(read.value.message);
      files.set(read.value.filePath, messages);
    });
  });
  if (issues.length > 0) throw new RatchetInputError(issues);
  return [...files].map(([filePath, messages]) => ({ filePath, messages }));
}
