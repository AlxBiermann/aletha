import { createHash } from "node:crypto";
import { InstalledError, onOneLine, readInstalled, renderInstalled } from "@aletha/core";
import type { InstalledEntry, InstalledManifest } from "@aletha/core";
import { TRACKED_SKILLS, skillTemplate } from "../../verify-skill/index.ts";
import type { InitInputs } from "./inputs.ts";

/** What the manifest reads of a planned path: how the run writes it, if it does. */
interface PlannedPath {
  readonly path: string;
  readonly write?: { readonly kind: string; readonly name?: string; readonly text?: string };
}

/** What `.aletha/installed.json` is planned from. */
export interface ManifestRequest {
  /** The manifest's text that is there; null when there is none. */
  readonly existing: string | null;
  readonly inputs: Pick<InitInputs, "cli" | "harnesses" | "repo">;
  /** The plan's paths before the manifest. */
  readonly actions: readonly PlannedPath[];
  /** The files rendered from a template that are recorded when created, beside the skills'. */
  readonly templated: ReadonlySet<string>;
}

const FIX = "correct the file or move it away, then run again";

/** `sha256:` and the hex SHA-256 of `bytes` (a string as UTF-8): a hash as the manifest holds it. */
export function hashOf(bytes: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

/**
 * Each file this run creates from a template, with the bytes it writes: every file of a tracked
 * skill as `installSkill` copies it, and each created path of `templated`.
 */
function createdFiles({ actions, templated }: ManifestRequest): [string, string | Uint8Array][] {
  return actions.flatMap(({ path, write }): [string, string | Uint8Array][] => {
    const skill = TRACKED_SKILLS.find((name) => write?.kind === "skill" && write.name === name);
    if (skill !== undefined) {
      return skillTemplate(skill).map(({ path: file, bytes }) => [`${path}/${file}`, bytes]);
    }
    if (write?.kind !== "file" || write.text === undefined || !templated.has(path)) return [];
    return [[path, write.text]];
  });
}

/** The manifest that is there (null for none), or the refusal of its text, one line per issue. */
function earlierManifest(
  existing: string | null,
): InstalledManifest | null | { problems: string[] } {
  if (existing === null) return null;
  try {
    return readInstalled(existing);
  } catch (error) {
    if (!(error instanceof InstalledError)) throw error;
    return { problems: error.issues.map((issue) => `${onOneLine(issue)}; ${FIX}`) };
  }
}

/**
 * The text of `.aletha/installed.json` after this run, or why the one that is there is refused.
 * Its inputs are the run's `cli`, the recorded harnesses with the run's, and the run's `repo`,
 * else the recorded one; its files keep every recorded entry and add one for each templated file
 * the run creates. Rendered by `renderInstalled`, so a run that changes nothing renders the bytes
 * it rendered before.
 */
export function manifestText(
  request: ManifestRequest,
): { readonly text: string } | { readonly problems: readonly string[] } {
  const earlier = earlierManifest(request.existing);
  if (earlier !== null && "problems" in earlier) return earlier;
  const { cli, harnesses, repo } = request.inputs;
  const files: Record<string, InstalledEntry> = { ...earlier?.files };
  for (const [path, bytes] of createdFiles(request)) {
    const hash = hashOf(bytes);
    files[path] = { written: hash, rendered: hash };
  }
  const manifest: InstalledManifest = {
    version: 1,
    inputs: {
      cli,
      harnesses: [...new Set([...(earlier?.inputs.harnesses ?? []), ...harnesses])],
      repo: repo ?? earlier?.inputs.repo ?? null,
    },
    files,
  };
  return { text: renderInstalled(manifest) };
}
