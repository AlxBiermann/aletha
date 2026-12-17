import { installSkill } from "../../verify-skill/index.ts";
import { createFile, createLink, replaceFile } from "./files.ts";
import type { Action, Write } from "./plan.ts";

/** What a run wrote, in the plan's order, and the line of the write that failed, if one did. */
export interface Applied {
  readonly done: readonly Action[];
  /** `<path>: <problem>`; the actions after it were not tried. */
  readonly failure: string | null;
}

/** Performs one write; the returned text is a refusal, null means done. A file system error throws. */
function write(root: string, path: string, change: Write): string | null {
  if (change.kind === "skill") {
    const result = installSkill(root, change.name);
    return result.ok ? null : result.refusal;
  }
  if (change.kind === "link") createLink(root, path, change.target);
  else if (change.kind === "replace") replaceFile(root, path, change.text);
  else createFile(root, path, change.text);
  return null;
}

/** The refusal of the write at `path`, a file system error included. */
function attempt(root: string, action: Action): string | null {
  if (action.change === "kept") return null;
  try {
    return write(root, action.path, action.write);
  } catch (error) {
    const cause = error instanceof Error ? error.message : String(error);
    return `could not be written (${cause}): the path changed since init read it, or init may not write there`;
  }
}

/**
 * Carries out a plan without problems, in its order, and stops at the first write that fails. A
 * new file and the link are created exclusively and an existing file is opened without following
 * a link, so an entry that appeared after planning is never overwritten or written through.
 */
export function applyPlan(root: string, actions: readonly Action[]): Applied {
  const done: Action[] = [];
  for (const action of actions) {
    const refusal = attempt(root, action);
    if (refusal !== null) return { done, failure: `${action.path}: ${refusal}` };
    done.push(action);
  }
  return { done, failure: null };
}
