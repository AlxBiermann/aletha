import { join } from "node:path";
import { SKILLS_DIR, resolveTarget, skillNames } from "./target.ts";

/**
 * The features of the verify skill at `root` with a recorded passing run, sorted; none without a
 * skill. A skill that cannot be used is a refusal, not an empty list.
 */
export function verifiedFeatures(
  root: string,
): { readonly features: readonly string[] } | { readonly refusal: string } {
  if (skillNames(join(root, SKILLS_DIR)).length === 0) return { features: [] };
  const target = resolveTarget({ root });
  if (!target.ok) return { refusal: target.refusal };
  return { features: [...target.value.records.verified].sort() };
}
