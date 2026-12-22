import { z } from "zod";
import type { RepoStack } from "./init-detect.ts";

/**
 * What a verifier may serve: each stack `aletha init detect` prints, except `node` and
 * `vite-react`, whose knowledge `references/web.md` already holds (#273), and `spring` (#1148).
 * Spring is no `RepoStack`: the detection sees Maven or Gradle, which are build tools of any Java
 * repository, and the generator's interview finds the framework.
 */
type VerifierId = Exclude<RepoStack, "node" | "vite-react"> | "spring";

/** Every verifier id once; the mapped type makes a stack added to `init-detect` a type error here. */
const VERIFIER_IDS: { readonly [Id in VerifierId]: Id } = {
  electron: "electron",
  next: "next",
  angular: "angular",
  nuxt: "nuxt",
  vue: "vue",
  solid: "solid",
  spring: "spring",
};

/** A framework verifier package's export (#273): `reference` is the generator's `references/<id>.md`. */
export interface Verifier {
  readonly id: VerifierId;
  readonly reference: string;
}

/** The generator file a verifier's reference becomes, relative to the skill folder. */
export interface VerifierReferenceFile {
  path: string;
  text: string;
}

export type VerifierReferences =
  { ok: true; files: VerifierReferenceFile[] } | { ok: false; problems: string[] };

/** A verifier's shape: a verifier id and a reference that opens with its title and ends in one newline. */
export const verifierSchema = z.strictObject({
  id: z.enum(VERIFIER_IDS),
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
