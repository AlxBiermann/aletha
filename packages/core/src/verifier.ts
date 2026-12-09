import { z } from "zod";
import type { RepoStack } from "./init-detect.ts";

/**
 * A framework verifier package's export (#273): its id is a stack `aletha init detect` prints,
 * `node` aside, and `reference` is the text the generator skill gets as `references/<id>.md`.
 */
export interface Verifier {
  readonly id: Exclude<RepoStack, "node">;
  readonly reference: string;
}

/** The generator file a verifier's reference becomes, relative to the skill folder. */
export interface VerifierReferenceFile {
  path: string;
  text: string;
}

export type VerifierReferences =
  { ok: true; files: VerifierReferenceFile[] } | { ok: false; problems: string[] };

/** A verifier's shape: a kebab-case id and a reference that opens with its title and ends in one newline. */
export const verifierSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "not kebab-case"),
  reference: z
    .string()
    .regex(/^# \S/, "the first line is not a title `# <title>`")
    .refine((text) => text.endsWith("\n") && !text.endsWith("\n\n"), {
      message: "does not end in exactly one newline",
    }),
});

function referencePath(id: string): string {
  return `references/${id}.md`;
}

function byPath(a: VerifierReferenceFile, b: VerifierReferenceFile): number {
  if (a.path === b.path) return 0;
  return a.path < b.path ? -1 : 1;
}

function schemaProblems(verifier: Verifier): string[] {
  const parsed = verifierSchema.safeParse(verifier);
  if (parsed.success) return [];
  return parsed.error.issues.map(
    (issue) =>
      `verifier ${verifier.id}: ${issue.path.length === 0 ? "(root)" : issue.path.join(".")}: ${issue.message}`,
  );
}

/**
 * The generator's reference files of the bundled verifiers, sorted by path, or one problem per
 * line in verifier order: a verifier the schema refuses, one listed twice, or one whose reference
 * the generator template (`taken`, paths relative to the skill folder) already holds.
 */
export function verifierReferences(
  verifiers: readonly Verifier[],
  taken: readonly string[],
): VerifierReferences {
  const takenPaths = new Set(taken);
  const seen = new Set<string>();
  const problems: string[] = [];
  for (const verifier of verifiers) {
    problems.push(...schemaProblems(verifier));
    if (seen.has(verifier.id)) problems.push(`verifier ${verifier.id} is listed twice`);
    seen.add(verifier.id);
    const path = referencePath(verifier.id);
    if (takenPaths.has(path)) {
      problems.push(`verifier ${verifier.id}: ${path} is also a file of the generator template`);
    }
  }
  if (problems.length > 0) return { ok: false, problems };
  const files = verifiers.map((verifier) => ({
    path: referencePath(verifier.id),
    text: verifier.reference,
  }));
  return { ok: true, files: files.sort(byPath) };
}
