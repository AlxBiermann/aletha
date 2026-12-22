import { existsSync, realpathSync } from "node:fs";
import { basename, join, resolve, sep } from "node:path";
import type { UsageHarness } from "@aletha/core";
import { claudeHead, codexHead, entries, headObjects, ompHead } from "./sessions.ts";
import type { Head, SessionQuery } from "./sessions.ts";

// One session file that a person names (L-4, `aletha correct session`): found by its id through
// file names alone, so no other session is opened, and checked to have run in the work tree by the
// first lines of the one file. No path, name or error of a harness's folder leaves this module.

/** Why no file is named by it: `missing`, `several` files of one id, or `foreign`: of another work tree. */
export type NamedSession =
  { readonly file: string } | { readonly fault: "missing" | "several" | "foreign" };

/** A session id as the harnesses make them: no separator, no pattern character. */
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{3,127}$/;

const foldersIn = (dir: string): string[] =>
  entries(dir, [])
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => join(dir, name));

const homeOf = (harness: UsageHarness, { env, home }: Pick<SessionQuery, "env" | "home">) =>
  ({
    claude: join(env.CLAUDE_CONFIG_DIR ?? join(home, ".claude"), "projects"),
    omp: join(home, ".omp", "agent", "sessions"),
    codex: join(env.CODEX_HOME ?? join(home, ".codex"), "sessions"),
  })[harness];

/** The files whose name holds the session id `id`, where `harness` keeps its sessions. */
function filesOf(harness: UsageHarness, id: string, query: Pick<SessionQuery, "env" | "home">) {
  const top = homeOf(harness, query);
  if (harness === "claude") {
    return foldersIn(top)
      .map((folder) => join(folder, `${id}.jsonl`))
      .filter((file) => existsSync(file));
  }
  const folders =
    harness === "omp" ? foldersIn(top) : foldersIn(top).flatMap(foldersIn).flatMap(foldersIn);
  const ends = harness === "omp" ? [`_${id}.jsonl`] : [`-${id}.jsonl`, `-${id}.jsonl.zst`];
  return folders.flatMap((folder) =>
    entries(folder, [])
      .filter((entry) => entry.isFile() && ends.some((end) => entry.name.endsWith(end)))
      .map(({ name }) => join(folder, name)),
  );
}

const headOf = (harness: UsageHarness, file: string): Head => {
  if (harness === "codex") return codexHead(file);
  return harness === "omp" ? ompHead(headObjects(file)) : claudeHead(headObjects(file));
};

/** Whether a session that ran in `cwd` ran in the work tree `root`, in its top folder or below. */
function ranIn(cwd: string | null, root: string): boolean {
  if (cwd === null || !existsSync(cwd)) return false;
  const [real, top] = [realpathSync(cwd), realpathSync(root)];
  return real === top || real.startsWith(`${top}${sep}`);
}

/**
 * The file of the session `named` of `harness`: a path, relative to `cwd` (anything with a
 * separator or the end of a session file's name), or a session id. The file must say in its first
 * lines that it ran in the work tree `query.root`.
 */
export function namedSession(
  harness: UsageHarness,
  named: string,
  cwd: string,
  query: Pick<SessionQuery, "env" | "home" | "root">,
): NamedSession {
  const path = basename(named) !== named || /\.jsonl(?:\.zst)?$/.test(named);
  if (!path && !ID.test(named)) return { fault: "missing" };
  const files = path ? [resolve(cwd, named)] : filesOf(harness, named, query);
  const [file] = files;
  if (file === undefined || !existsSync(file)) return { fault: "missing" };
  if (files.length > 1) return { fault: "several" };
  return ranIn(headOf(harness, file).cwd, query.root) ? { file } : { fault: "foreign" };
}
