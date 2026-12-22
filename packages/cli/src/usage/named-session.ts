import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, realpathSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { UsageHarness } from "@aletha/core";
import { claudeHead, codexHead, entries, headObjects, ompHead } from "./sessions.ts";
import type { Head, SessionQuery } from "./sessions.ts";

// One session file that a person names (L-4, `aletha correct session`): found by its id through
// file names alone, so no other session is opened, and checked to have run in the work tree by the
// first lines of the one file. No path, name or error of a harness's folder leaves this module.

/** Why no file is named by it: `missing`, `irregular` (a link, folder or pipe), `several` files of one id, or `foreign`: of another work tree. */
export type NamedSession =
  { readonly file: string } | { readonly fault: "missing" | "irregular" | "several" | "foreign" };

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
  if (harness === "omp") return ompHead(headObjects(file));
  // A first message longer than the usual head is read whole.
  const head = claudeHead(headObjects(file));
  return head.cwd === null ? claudeHead(headObjects(file, statSync(file).size)) : head;
};

/**
 * Whether a session that ran in `cwd` ran in the work tree `root`: git says so, since another work
 * tree, a submodule or a clone can lie below its top folder.
 */
function ranIn(cwd: string | null, { root, env }: Pick<SessionQuery, "env" | "root">): boolean {
  if (cwd === null || !existsSync(cwd)) return false;
  const clean = Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith("GIT_")));
  const args = ["rev-parse", "--show-toplevel"];
  const { status, stdout } = spawnSync("git", args, { cwd, env: clean, encoding: "utf8" });
  const top = stdout.replace(/\r?\n$/, "");
  return status === 0 && existsSync(top) && realpathSync(top) === realpathSync(root);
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
  // Before its head is read: opening a pipe would wait for a writer, and a link leads elsewhere.
  if (!lstatSync(file).isFile()) return { fault: "irregular" };
  return ranIn(headOf(harness, file).cwd, query) ? { file } : { fault: "foreign" };
}
