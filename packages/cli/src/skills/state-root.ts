import { LocalError, stateRoot, workTreeTop } from "../local/index.ts";

/** The local folder whose skills are the default, or null; or why it cannot be named (one line). */
export type LocalSkillsRoot = { ok: true; folder: string | null } | { ok: false; refusal: string };

/**
 * The local folder when it is the state root of the git work tree around `cwd`
 * (docs/architecture/local-mode.md); null outside git and when the state root is the work tree.
 * A relative `ALETHA_HOME` is refused with its one line.
 */
export function localSkillsRoot(cwd: string): LocalSkillsRoot {
  let top: string;
  try {
    top = workTreeTop(cwd);
  } catch (error) {
    if (error instanceof LocalError) return { ok: true, folder: null };
    throw error;
  }
  try {
    const root = stateRoot(top);
    return { ok: true, folder: root === top ? null : root };
  } catch (error) {
    if (error instanceof LocalError) return { ok: false, refusal: error.message };
    throw error;
  }
}
